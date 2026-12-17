package plugin

import (
	"net/http"
	"strings"
	"testing"
)

func TestReadTruncatedErrorBody(t *testing.T) {
	f := func(body, want string) {
		t.Helper()
		got, err := readTruncatedErrorBody(strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		if got != want {
			t.Fatalf("readTruncatedErrorBody() returned %d bytes, want %d", len(got), len(want))
		}
	}
	f("", "")
	f(" bad query\n", "bad query")
	f(strings.Repeat("a", errorBodyLimitBytes+1), strings.Repeat("a", errorBodyLimitBytes))
}

func TestVLStatusError(t *testing.T) {
	const withText = "VictoriaLogs returned status 400: bad query"
	const statusOnly = "VictoriaLogs returned status 400"

	f := func(contentEncoding string, body []byte, want string) {
		t.Helper()
		resp := encodedResponse(http.StatusBadRequest, contentEncoding, body)
		if got := vlStatusError(resp).Error(); got != want {
			t.Fatalf("vlStatusError() for %q = %q, want %q", contentEncoding, got, want)
		}
	}
	f("", []byte(" bad query\n"), withText)
	f("gzip", compressBody(t, "gzip", "bad query"), withText)
	f("deflate", compressBody(t, "deflate", "bad query"), withText)
	f("zstd", compressBody(t, "zstd", "bad query"), withText)
	f("br", compressBody(t, "br", "bad query"), withText)
	f("compress", []byte("bad query"), statusOnly)
	f("gzip", []byte("not gzip"), statusOnly)
}
