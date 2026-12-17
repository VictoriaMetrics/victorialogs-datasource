package plugin

import (
	"bytes"
	"compress/gzip"
	"compress/zlib"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/andybalholm/brotli"
	"github.com/klauspost/compress/zstd"
)

// compressBody packs the text with the coding that the Content-Encoding value names
func compressBody(t *testing.T, encoding, text string) []byte {
	t.Helper()
	var buf bytes.Buffer
	var w io.WriteCloser
	switch encoding {
	case "":
		return []byte(text)
	case "gzip":
		w = gzip.NewWriter(&buf)
	case "deflate":
		w = zlib.NewWriter(&buf)
	case "zstd":
		zw, err := zstd.NewWriter(&buf)
		if err != nil {
			t.Fatal(err)
		}
		w = zw
	case "br":
		w = brotli.NewWriter(&buf)
	default:
		t.Fatalf("no writer for the encoding %q", encoding)
	}
	if _, err := w.Write([]byte(text)); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func encodedResponse(status int, contentEncoding string, body []byte) *http.Response {
	resp := &http.Response{
		StatusCode: status,
		Header:     http.Header{},
		Body:       io.NopCloser(bytes.NewReader(body)),
	}
	if contentEncoding != "" {
		resp.Header.Set("Content-Encoding", contentEncoding)
	}
	return resp
}

// newAlwaysCompressingServer answers every path with the body in the given coding, whatever the request accepts
func newAlwaysCompressingServer(t *testing.T, status int, encoding, text string) *httptest.Server {
	t.Helper()
	body := compressBody(t, encoding, text)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Content-Encoding", encoding)
		w.WriteHeader(status)
		_, _ = w.Write(body)
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestDecodedBody(t *testing.T) {
	const text = `{"status":"success"}`

	f := func(contentEncoding, packedWith string) {
		t.Helper()
		resp := encodedResponse(http.StatusOK, contentEncoding, compressBody(t, packedWith, text))
		body, err := decodedBody(resp)
		if err != nil {
			t.Fatalf("decodedBody(%q) error: %s", contentEncoding, err)
		}
		got, err := io.ReadAll(body)
		if err != nil {
			t.Fatalf("decodedBody(%q) read error: %s", contentEncoding, err)
		}
		if err := body.Close(); err != nil {
			t.Fatalf("decodedBody(%q) close error: %s", contentEncoding, err)
		}
		if string(got) != text {
			t.Fatalf("decodedBody(%q) = %q, want %q", contentEncoding, got, text)
		}
	}
	f("", "")
	f("identity", "")
	f("gzip", "gzip")
	f("x-gzip", "gzip")
	f(" GZIP ", "gzip")
	f("deflate", "deflate")
	f("zstd", "zstd")
	f("br", "br")
}

func TestDecodedBodyRejectsZstdWindowAboveLimit(t *testing.T) {
	var packed bytes.Buffer
	zw, err := zstd.NewWriter(&packed, zstd.WithWindowSize(2*zstdMaxWindowBytes))
	if err != nil {
		t.Fatal(err)
	}
	chunk := make([]byte, 1024*1024)
	for written := 0; written < 2*zstdMaxWindowBytes; written += len(chunk) {
		if _, err := zw.Write(chunk); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}

	body, err := decodedBody(encodedResponse(http.StatusOK, "zstd", packed.Bytes()))
	if err != nil {
		return
	}
	if _, err := io.ReadAll(body); err == nil {
		t.Fatal("decodedBody() read a zstd frame with a window above the limit")
	}
}

func TestDecodedBodyRejectsUnknownEncoding(t *testing.T) {
	f := func(contentEncoding string) {
		t.Helper()
		_, err := decodedBody(encodedResponse(http.StatusOK, contentEncoding, []byte("text")))
		if !errors.Is(err, errUnsupportedEncoding) {
			t.Fatalf("decodedBody(%q) error = %v, want %v", contentEncoding, err, errUnsupportedEncoding)
		}
	}
	f("compress")
	f("gzip, br")
}

func TestDecodedBodyRejectsBodyInOtherEncoding(t *testing.T) {
	_, err := decodedBody(encodedResponse(http.StatusOK, "gzip", []byte("plain text")))
	if err == nil {
		t.Fatal("decodedBody() returned no error for a body that is not gzip")
	}
}
