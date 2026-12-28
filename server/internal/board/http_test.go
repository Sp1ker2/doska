package board

import (
	"net/http/httptest"
	"testing"
)

func TestOtherSitesAreRefused(t *testing.T) {
	h := Handler(&Hub{}, nil) // refused before anything is touched
	for _, path := range []string{"/api/boards", "/api/boards/x/guests"} {
		r := httptest.NewRequest("POST", path, nil)
		r.Header.Set("Origin", "https://evil.example")
		r.Header.Set("Sec-Fetch-Site", "cross-site")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != 403 {
			t.Errorf("%s from another site: %d, want 403", path, w.Code)
		}
	}
}
