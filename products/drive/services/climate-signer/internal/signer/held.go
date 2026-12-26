package signer

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/climate"
	"github.com/bentbrain/bent-mono/products/drive/services/climate-signer/internal/tesla"
)

// tokens are kept in memory only, until the command is sent or runs out of time.
type tokens struct {
	tesla tesla.Token
	grant string
}

type heldTokens struct {
	mutex sync.Mutex
	items map[string]tokens
}

func newHeldTokens() *heldTokens { return &heldTokens{items: map[string]tokens{}} }

func (h *heldTokens) keep(id string, item tokens) {
	h.mutex.Lock()
	defer h.mutex.Unlock()
	h.items[id] = item
}

// take returns the tokens for a command and forgets them.
func (h *heldTokens) take(id string) (tokens, bool) {
	h.mutex.Lock()
	defer h.mutex.Unlock()
	item, found := h.items[id]
	delete(h.items, id)
	return item, found
}

func (h *heldTokens) ids() []string {
	h.mutex.Lock()
	defer h.mutex.Unlock()
	return slices.Collect(maps.Keys(h.items))
}

const maxGrantAnswer = 1024

// grantChecker asks Drive whether the app's access is still active.
type grantChecker struct {
	address string
	http    *http.Client
}

func newGrantChecker(address string) *grantChecker {
	return &grantChecker{address: address, http: &http.Client{
		Timeout:       4 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

// check returns NoReason only when Drive clearly answers that access is active.
func (g *grantChecker) check(ctx context.Context, grant string) climate.Reason {
	body, err := json.Marshal(map[string]string{"grantToken": grant})
	if err != nil {
		return climate.AccessUnconfirmed
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, g.address, bytes.NewReader(body))
	if err != nil {
		return climate.AccessUnconfirmed
	}
	request.Header.Set("Content-Type", "application/json")
	response, err := g.http.Do(request)
	if err != nil {
		return climate.AccessUnconfirmed
	}
	defer func() { _ = response.Body.Close() }()
	answer, err := io.ReadAll(io.LimitReader(response.Body, maxGrantAnswer+1))
	var compact bytes.Buffer
	if err != nil || len(answer) > maxGrantAnswer || response.StatusCode != http.StatusOK || json.Compact(&compact, answer) != nil {
		return climate.AccessUnconfirmed
	}
	switch compact.String() {
	case `{"active":true}`:
		return climate.NoReason
	case `{"active":false}`:
		return climate.AccessEnded
	default:
		return climate.AccessUnconfirmed
	}
}

// limiter allows a number of uses in each period, shared by everyone.
type limiter struct {
	mutex  sync.Mutex
	limit  int
	period time.Duration
	start  time.Time
	used   int
}

func newLimiter(limit int, period time.Duration) *limiter {
	return &limiter{limit: limit, period: period}
}

func (l *limiter) allow(now time.Time) bool {
	l.mutex.Lock()
	defer l.mutex.Unlock()
	if now.Sub(l.start) >= l.period {
		l.start, l.used = now, 0
	}
	l.used++
	return l.used <= l.limit
}
