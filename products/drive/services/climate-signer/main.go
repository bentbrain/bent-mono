// Command climate-signer hosts the approval page for Drive's climate commands, and signs and sends
// the commands that people approve.
package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/signer"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/store"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/tesla"
)

const usage = `Usage:
  climate-signer serve
  climate-signer commands on | off | status
  climate-signer passkeys enroll --user <Drive member ID>
  climate-signer passkeys list
  climate-signer passkeys remove <passkey ID>
  climate-signer log show | verify
  climate-signer new-web-key

Settings come from the environment:
  SIGNER_CONFIG      configuration as JSON, or SIGNER_CONFIG_FILE with its path
  TESLA_COMMAND_KEY  the car's command key as PEM, or TESLA_COMMAND_KEY_FILE (serve only)
  SIGNER_DATA_DIR    where the database is kept, /data by default
  PORT               the port to serve, 8080 by default
`

var errUsage = errors.New("unknown command")

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	err := run(ctx, os.Args[1:], os.Stdout)
	if errors.Is(err, errUsage) {
		fmt.Fprint(os.Stderr, usage)
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "climate-signer:", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, arguments []string, out io.Writer) error {
	first, second := argument(arguments, 0), argument(arguments, 1)
	switch {
	case first == "serve" && len(arguments) == 1:
		return serve(ctx, out)
	case first == "new-web-key" && len(arguments) == 1:
		return newWebKey(out)
	case first == "commands" && len(arguments) == 2:
		return withStore(ctx, func(data *store.Store) error { return commands(ctx, data, second, out) })
	case first == "passkeys" && len(arguments) >= 2:
		return withStore(ctx, func(data *store.Store) error {
			return passkeys(ctx, data, second, arguments[2:], out)
		})
	case first == "log" && len(arguments) == 2 && (second == "show" || second == "verify"):
		return withStore(ctx, func(data *store.Store) error { return readLog(ctx, data, second, out) })
	default:
		return errUsage
	}
}

func argument(arguments []string, position int) string {
	if position < len(arguments) {
		return arguments[position]
	}
	return ""
}

// setting reads a value from the environment or from the file named by NAME_FILE.
func setting(name string) ([]byte, error) {
	if path := os.Getenv(name + "_FILE"); path != "" {
		return os.ReadFile(path)
	}
	value := os.Getenv(name)
	if value == "" {
		return nil, fmt.Errorf("set %s or %s_FILE", name, name)
	}
	return []byte(value), nil
}

func loadConfig() (*signer.Config, error) {
	text, err := setting("SIGNER_CONFIG")
	if err != nil {
		return nil, err
	}
	return signer.ParseConfig(text)
}

func dataDirectory() string {
	if directory := os.Getenv("SIGNER_DATA_DIR"); directory != "" {
		return directory
	}
	return "/data"
}

// withStore opens the running signer's database for an operator command.
func withStore(ctx context.Context, work func(*store.Store) error) (err error) {
	directory := dataDirectory()
	if err := becomeOwner(store.Path(directory)); err != nil {
		return err
	}
	data, err := store.Open(ctx, directory, store.Options{})
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, data.Close()) }()
	return work(data)
}

// becomeOwner switches from root to the database's owner. Host consoles often start as root, and
// SQLite files made by root would stop the signer from using its own database.
func becomeOwner(path string) error {
	if os.Geteuid() != 0 {
		return nil
	}
	info, err := os.Stat(path)
	if err != nil {
		return err
	}
	owner, ok := info.Sys().(*syscall.Stat_t)
	if !ok || owner.Uid == 0 {
		return nil
	}
	if err := syscall.Setgroups(nil); err != nil {
		return err
	}
	if err := syscall.Setgid(int(owner.Gid)); err != nil {
		return err
	}
	return syscall.Setuid(int(owner.Uid))
}

func commands(ctx context.Context, data *store.Store, action string, out io.Writer) error {
	switch action {
	case "on", "off":
		cancelled, err := data.SetSwitch(ctx, action == "on")
		if err != nil {
			return err
		}
		_, err = fmt.Fprintf(out, "Commands are %s. Waiting requests cancelled: %d.\n", action, cancelled)
		if err != nil || action == "on" {
			return err
		}
		return settleOff(ctx, data, out)
	case "status":
		state, err := data.ReadSwitch(ctx)
		if err != nil {
			return fmt.Errorf("the switch cannot be read, so commands are off: %w", err)
		}
		text := "off"
		if state.On {
			text = "on"
		}
		_, err = fmt.Fprintf(out, "Commands are %s.\n", text)
		return err
	default:
		return errUsage
	}
}

// settleOff returns once no change can leave the signer any more. One that was already marked as
// being sent leaves within a short, fixed time or not at all.
func settleOff(ctx context.Context, data *store.Store, out io.Writer) error {
	sending, err := data.Sending(ctx)
	if err != nil || len(sending) == 0 {
		return err
	}
	if _, err := fmt.Fprintln(out, "A change was already on its way. Check the car in the Tesla app."); err != nil {
		return err
	}
	select {
	case <-time.After(signer.AccessHolds):
	case <-ctx.Done():
		return ctx.Err()
	}
	_, err = fmt.Fprintln(out, "Nothing else will be sent.")
	return err
}

func passkeys(
	ctx context.Context, data *store.Store, action string, arguments []string, out io.Writer,
) error {
	switch action {
	case "enroll":
		flags := flag.NewFlagSet("passkeys enroll", flag.ContinueOnError)
		flags.SetOutput(io.Discard)
		userID := flags.String("user", "", "")
		if flags.Parse(arguments) != nil || flags.NArg() != 0 || *userID == "" {
			return errUsage
		}
		config, err := loadConfig()
		if err != nil {
			return err
		}
		owner, found := config.Owner(*userID)
		if !found {
			return errors.New("that member ID is not in the owner list")
		}
		code, err := data.NewEnrolment(ctx, *userID)
		if err != nil {
			return err
		}
		_, err = fmt.Fprintf(
			out, "Adding a passkey for %s.\nOpen %s/enroll\nEnter this code within %d minutes: %s\n",
			owner.Name, config.PublicOrigin, int(store.EnrolmentTime/time.Minute), code,
		)
		return err
	case "list":
		if len(arguments) != 0 {
			return errUsage
		}
		items, err := data.Passkeys(ctx, "")
		if err != nil {
			return err
		}
		if len(items) == 0 {
			_, err := fmt.Fprintln(out, "No passkeys.")
			return err
		}
		for _, item := range items {
			if _, err := fmt.Fprintf(
				out, "%s\t%s\t%s\tadded %s\n",
				item.ID, item.UserID, item.Name, item.AddedAt.UTC().Format(time.RFC3339),
			); err != nil {
				return err
			}
		}
		return nil
	case "remove":
		if len(arguments) != 1 {
			return errUsage
		}
		if err := data.RemovePasskey(ctx, arguments[0]); err != nil {
			return err
		}
		_, err := fmt.Fprintln(out, "Passkey removed.")
		return err
	default:
		return errUsage
	}
}

func readLog(ctx context.Context, data *store.Store, action string, out io.Writer) error {
	var visit func(string)
	if action == "show" {
		visit = func(line string) { _, _ = fmt.Fprintln(out, line) }
	}
	head, err := data.ReadLog(ctx, visit)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintf(out, "Log is complete. Entries: %d. Last hash: %s\n", head.Number, head.Hash)
	return err
}

// newWebKey prints a key pair for the messages that Drive sends to the signer.
func newWebKey(out io.Writer) error {
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return err
	}
	encoded, err := x509.MarshalPKCS8PrivateKey(private)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintf(
		out, "Drive setting CLIMATE_SIGNER_SIGNING_KEY (secret):\n%s\n\nSigner setting webPublicKey:\n%s\n",
		base64.StdEncoding.EncodeToString(encoded), base64.StdEncoding.EncodeToString(public),
	)
	return err
}

func serve(ctx context.Context, out io.Writer) (err error) {
	if os.Geteuid() == 0 {
		return errors.New("serve must not run as root")
	}
	log := slog.New(slog.NewJSONHandler(out, nil))
	config, err := loadConfig()
	if err != nil {
		return err
	}
	keyText, err := setting("TESLA_COMMAND_KEY")
	if err != nil {
		return err
	}
	if err := os.Unsetenv("TESLA_COMMAND_KEY"); err != nil {
		return err
	}
	key, err := tesla.ParseKey(keyText)
	clear(keyText)
	if err != nil {
		return err
	}
	directory := dataDirectory()
	unlock, err := lock(filepath.Join(directory, "signer.lock"))
	if err != nil {
		return err
	}
	defer unlock()
	data, err := store.Open(ctx, directory, store.Options{
		Create: true,
		OnLog: func(number int64, hash string) {
			log.Info("log entry", "number", number, "hash", hash)
		},
	})
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, data.Close()) }()

	server, err := signer.New(ctx, config, data, tesla.NewClient(config.FleetOrigin(), key, nil), log)
	if err != nil {
		return err
	}
	state, err := data.ReadSwitch(ctx)
	if err != nil {
		log.Error("could not read the command switch", "error", err)
	}
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	listener, err := net.Listen("tcp", ":"+port)
	if err != nil {
		return err
	}
	log.Info("ready", "port", port, "commandsOn", state.On, "commandKeyFingerprint", key.Fingerprint())
	announce := func(ctx context.Context) {
		if err := data.Announce(ctx); err != nil {
			log.Error("could not read new log entries", "error", err)
		}
	}
	go every(ctx, time.Second, announce)
	err = serveUntil(ctx, server, listener)
	announce(context.WithoutCancel(ctx))
	return err
}

func every(ctx context.Context, period time.Duration, work func(context.Context)) {
	tick := time.NewTicker(period)
	defer tick.Stop()
	for {
		select {
		case <-tick.C:
			work(ctx)
		case <-ctx.Done():
			return
		}
	}
}

// serveUntil serves until ctx ends, then lets a command that is being sent finish.
func serveUntil(ctx context.Context, server *signer.Server, listener net.Listener) error {
	web := &http.Server{
		Handler: server, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second,
		WriteTimeout: 90 * time.Second, IdleTimeout: time.Minute, MaxHeaderBytes: 16 << 10,
	}
	failed := make(chan error, 1)
	go func() { failed <- web.Serve(listener) }()
	tick := time.NewTicker(5 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-tick.C:
			server.Tidy(ctx)
		case err := <-failed:
			return err
		case <-ctx.Done():
			closing, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Minute)
			defer cancel()
			return web.Shutdown(closing)
		}
	}
}

// lock makes sure only one signer uses the data directory.
func lock(path string) (unlock func(), err error) {
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return nil, errors.Join(errors.New("another signer is using this data directory"), file.Close())
	}
	return func() { _ = file.Close() }, nil
}
