package plugin

import (
	"fmt"
	"io"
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
			t.Fatalf("readTruncatedErrorBody() = %q, want %q", got, want)
		}
	}
	f("", "")
	f(" bad query\n", "bad query")
	f(strings.Repeat("a", errorBodyLimitBytes+1), strings.Repeat("a", errorBodyLimitBytes))
}

func TestStatusErrorWithBodyDecodesTheBody(t *testing.T) {
	const statusOnly = "VictoriaLogs or a proxy in front of it returned status 400 (Bad Request)"
	const withText = statusOnly + ": bad query"

	f := func(contentEncoding string, body []byte, want string) {
		t.Helper()
		resp := encodedResponse(http.StatusBadRequest, contentEncoding, body)
		if got := statusErrorWithBody(resp).Error(); got != want {
			t.Fatalf("statusErrorWithBody() for %q = %q, want %q", contentEncoding, got, want)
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

func TestStatusError(t *testing.T) {
	const requestURL = "http://vl:9428/select/logsql/query?token=secret"
	const urlBytes = len("/select/logsql/query?token=secret")
	const prefix = "VictoriaLogs or a proxy in front of it returned status "
	const proxyLimit = "raise the URL limit of the proxy (nginx: large_client_header_buffers)"

	f := func(statusCode int, method, want string) {
		t.Helper()
		req, err := http.NewRequest(method, requestURL, nil)
		if err != nil {
			t.Fatal(err)
		}
		got := statusError(&http.Response{StatusCode: statusCode, Request: req}).Error()
		if got != prefix+want {
			t.Fatalf("status %d: got %q, want %q", statusCode, got, prefix+want)
		}
		if strings.Contains(got, "secret") {
			t.Fatalf("status %d: the text %q has a part of the request URL", statusCode, got)
		}
	}

	f(http.StatusInternalServerError, http.MethodGet, "500 (Internal Server Error)")
	f(599, http.MethodGet, "599")
	f(http.StatusRequestURITooLong, http.MethodGet, fmt.Sprintf(
		"414 (Request URI Too Long): the request URL is too long (%d bytes). Select fewer variable values, set the HTTP method of the data source to POST, or %s", urlBytes, proxyLimit))
	f(http.StatusRequestURITooLong, http.MethodPost, fmt.Sprintf(
		"414 (Request URI Too Long): the request URL is too long (%d bytes). Make the query of the data source URL and the custom query parameters shorter, or %s", urlBytes, proxyLimit))
	f(http.StatusUnauthorized, http.MethodPost, "401 (Unauthorized): check the credentials of the data source")
	f(http.StatusBadGateway, http.MethodPost, "502 (Bad Gateway): the proxy cannot connect to VictoriaLogs")
	f(http.StatusForbidden, http.MethodPost, "403 (Forbidden): the credentials of the data source have no access to this path or tenant")
	f(http.StatusRequestHeaderFieldsTooLarge, http.MethodPost, "431 (Request Header Fields Too Large): the request URL or the request headers are too long. "+
		"Select fewer variable values, make the custom HTTP headers of the data source shorter, or raise the header limit of the proxy (nginx: large_client_header_buffers)")
	f(http.StatusServiceUnavailable, http.MethodPost, "503 (Service Unavailable): VictoriaLogs or the proxy is not ready or has too much load")
	f(http.StatusGatewayTimeout, http.MethodPost, "504 (Gateway Timeout): VictoriaLogs did not answer the proxy in time. Select a shorter time range, or raise the timeout of the proxy")
	f(http.StatusMovedPermanently, http.MethodPost, "301 (Moved Permanently): "+redirectHint)
	f(http.StatusSeeOther, http.MethodPost, "303 (See Other): "+redirectHint)
	f(http.StatusMovedPermanently, http.MethodGet, "301 (Moved Permanently)")
	f(http.StatusTemporaryRedirect, http.MethodPost, "307 (Temporary Redirect)")

	for statusCode := range statusHints {
		req, _ := http.NewRequest(http.MethodPost, requestURL, nil)
		got := statusError(&http.Response{StatusCode: statusCode, Request: req}).Error()
		if !strings.HasPrefix(got, prefix) || !strings.Contains(got, "): ") {
			t.Fatalf("status %d: the text %q has no hint", statusCode, got)
		}
	}
}

func TestStatusErrorWithBody(t *testing.T) {
	f := func(statusCode int, body, want string) {
		t.Helper()
		req, err := http.NewRequest(http.MethodPost, "http://vl:9428"+instantQueryPath, nil)
		if err != nil {
			t.Fatal(err)
		}
		resp := &http.Response{StatusCode: statusCode, Request: req, Body: io.NopCloser(strings.NewReader(body))}
		if got := statusErrorWithBody(resp).Error(); got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	}
	const teapot = "VictoriaLogs or a proxy in front of it returned status 418 (I'm a teapot)"
	f(http.StatusTeapot, "", teapot)
	f(http.StatusTeapot, " cannot parse query\n", teapot+": cannot parse query")

	// The page of a redirect has the new address, so the text must not have the page
	const redirectPage = `<a href="http://vl:9428/new?token=secret">Moved Permanently</a>`
	f(http.StatusMovedPermanently, redirectPage, "VictoriaLogs or a proxy in front of it returned status 301 (Moved Permanently): "+redirectHint)
	f(http.StatusTemporaryRedirect, redirectPage, "VictoriaLogs or a proxy in front of it returned status 307 (Temporary Redirect)")
}

func TestStatusErrorWithBodyHasNoPageOfProxy(t *testing.T) {
	const want = "VictoriaLogs or a proxy in front of it returned status 502 (Bad Gateway): the proxy cannot connect to VictoriaLogs"

	f := func(contentType string) {
		t.Helper()
		resp := &http.Response{
			StatusCode: http.StatusBadGateway,
			Header:     http.Header{"Content-Type": {contentType}},
			Body:       io.NopCloser(strings.NewReader("<html><h1>502 Bad Gateway</h1></html>")),
		}
		if got := statusErrorWithBody(resp).Error(); got != want {
			t.Fatalf("Content-Type %q: got %q, want %q", contentType, got, want)
		}
	}
	f("text/html")
	f("text/html; charset=utf-8")
	f("TEXT/HTML")
}

func TestStatusHintWithoutRequest(t *testing.T) {
	const want = "VictoriaLogs or a proxy in front of it returned status 414 (Request URI Too Long)"
	if got := statusError(&http.Response{StatusCode: http.StatusRequestURITooLong}).Error(); got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}
