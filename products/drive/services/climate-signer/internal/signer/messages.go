package signer

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
)

const (
	messageDomain = "bent-drive-signer-v1"
	messageWindow = time.Minute

	timeHeader      = "Drive-Signer-Time"
	idHeader        = "Drive-Signer-Id"
	signatureHeader = "Drive-Signer-Signature"
)

var errMessage = errors.New("the request signature is not valid")

// messageText is what Drive signs for each request. The signer's own origin is part of it, so a
// message for one signer means nothing to another.
func messageText(method, path string, body []byte, at, id, origin string) []byte {
	sum := sha256.Sum256(body)
	return []byte(strings.Join([]string{
		messageDomain, method, path, hex.EncodeToString(sum[:]), at, id, origin,
	}, "\n"))
}

// checkMessage accepts a request once, if Drive signed it within the last minute.
func (s *Server) checkMessage(ctx context.Context, request *http.Request, body []byte) error {
	at, id := request.Header.Get(timeHeader), request.Header.Get(idHeader)
	signature, err := base64.RawURLEncoding.DecodeString(request.Header.Get(signatureHeader))
	if err != nil || !oneTimeFormat.MatchString(id) || request.URL.RawQuery != "" {
		return errMessage
	}
	seconds, err := strconv.ParseInt(at, 10, 64)
	if err != nil || strconv.FormatInt(seconds, 10) != at {
		return errMessage
	}
	sentAt := time.Unix(seconds, 0)
	if s.now().Sub(sentAt).Abs() > messageWindow {
		return errMessage
	}
	text := messageText(request.Method, request.URL.Path, body, at, id, s.config.PublicOrigin)
	if !ed25519.Verify(s.config.webKey, text, signature) {
		return errMessage
	}
	if err := s.store.UseMessage(ctx, id, sentAt.Add(2*messageWindow)); err != nil {
		return errMessage
	}
	return nil
}
