package plugin

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/httpclient"
)

const (
	tenantJSONData       = `{"multitenancyHeaders":{"AccountID":"7","ProjectID":"9"}}`
	fieldNamesTarget     = "/select/logsql/field_names"
	tenantIDsTarget      = "/select/tenant_ids"
	buildInfoRequestPath = "/select/buildinfo"
)

// headerRecorder is a VictoriaLogs stand-in that keeps the headers of the last request to each path.
type headerRecorder struct {
	*httptest.Server
	mu      sync.Mutex
	headers map[string]http.Header
}

func newHeaderRecorder(t *testing.T) *headerRecorder {
	t.Helper()
	rec := &headerRecorder{headers: map[string]http.Header{}}
	rec.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rec.mu.Lock()
		rec.headers[r.URL.Path] = r.Header.Clone()
		rec.mu.Unlock()
		_, _ = w.Write([]byte(`{}`))
	}))
	t.Cleanup(rec.Close)
	return rec
}

func (rec *headerRecorder) tenantOf(t *testing.T, path string) (accountID, projectID string) {
	t.Helper()
	rec.mu.Lock()
	defer rec.mu.Unlock()
	headers, ok := rec.headers[path]
	if !ok {
		t.Fatalf("VictoriaLogs got no request to %s", path)
	}
	return headers.Get(accountIDHeader), headers.Get(projectIDHeader)
}

func newTenantInstance(t *testing.T, datasourceURL string) *DatasourceInstance {
	t.Helper()
	settings := backend.DataSourceInstanceSettings{URL: datasourceURL, JSONData: []byte(tenantJSONData)}
	instance, err := newDatasourceInstance(context.Background(), settings)
	if err != nil {
		t.Fatalf("newDatasourceInstance() error: %s", err)
	}
	return instance.(*DatasourceInstance)
}

func callResourceHandler(handler http.HandlerFunc, method, target, body, datasourceURL string) {
	ctx := backend.WithPluginContext(context.Background(), exportPluginContext(datasourceURL, tenantJSONData))
	req := httptest.NewRequest(method, target, strings.NewReader(body)).WithContext(ctx)
	handler(httptest.NewRecorder(), req)
}

func TestRequestsToVictoriaLogsCarryTenantHeaders(t *testing.T) {
	ctx := context.Background()

	f := func(name, path string, send func(t *testing.T, rec *headerRecorder)) {
		t.Helper()
		t.Run(name, func(t *testing.T) {
			rec := newHeaderRecorder(t)
			send(t, rec)
			accountID, projectID := rec.tenantOf(t, path)
			if accountID != "7" || projectID != "9" {
				t.Fatalf("got tenant %q:%q, want 7:9", accountID, projectID)
			}
		})
	}

	f("query", instantQueryPath, func(t *testing.T, rec *headerRecorder) {
		body, err := newTenantInstance(t, rec.URL).datasourceQuery(ctx, &Query{Expr: "*"}, false)
		if err == nil {
			_ = body.Close()
		}
	})

	f("live tail", tailQueryPath, func(t *testing.T, rec *headerRecorder) {
		body, err := newTenantInstance(t, rec.URL).datasourceQuery(ctx, &Query{Expr: "*"}, true)
		if err == nil {
			_ = body.Close()
		}
	})

	f("health check", instantQueryPath, func(t *testing.T, rec *headerRecorder) {
		_, _ = checkHealthWithInstance(ctx, newTenantInstance(t, rec.URL))
	})

	f("version", buildInfoRequestPath, func(t *testing.T, rec *headerRecorder) {
		_, _ = fetchVictoriaLogsVersion(ctx, newTenantInstance(t, rec.URL))
	})

	f("export", instantQueryPath, func(t *testing.T, rec *headerRecorder) {
		resp, err := newTenantInstance(t, rec.URL).openExport(ctx, urlTarget(t, rec.URL+instantQueryPath))
		if err == nil {
			_ = resp.Body.Close()
		}
	})

	f("field names", fieldNamesTarget, func(t *testing.T, rec *headerRecorder) {
		callResourceHandler(NewDatasource().VLAPIQuery, http.MethodPost, fieldNamesTarget, `{"query":"*"}`, rec.URL)
	})
}

func TestTenantIDsRequestHasNoTenantHeaders(t *testing.T) {
	rec := newHeaderRecorder(t)

	callResourceHandler(NewDatasource().VLAPITenantIDs, http.MethodGet, tenantIDsTarget, "", rec.URL)

	accountID, projectID := rec.tenantOf(t, tenantIDsTarget)
	if accountID != "" || projectID != "" {
		t.Fatalf("got tenant %q:%q, want no tenant headers", accountID, projectID)
	}
}

func TestTenantIDsRequestKeepsQueryOfDatasourceURL(t *testing.T) {
	// url.Values cannot hold "flag" without "=" and drops "x=a;b", so the plugin must not parse this query
	const datasourceQuery = "b=2&a=1&flag&x=a;b"

	for _, method := range []string{http.MethodGet, http.MethodPost} {
		var gotQuery, gotContentType string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotQuery = r.URL.RawQuery
			gotContentType = r.Header.Get("Content-Type")
			_, _ = w.Write([]byte(`[]`))
		}))

		callResourceHandler(NewDatasource().VLAPITenantIDs, method, tenantIDsTarget, "", srv.URL+"?"+datasourceQuery)
		srv.Close()

		if gotQuery != datasourceQuery {
			t.Fatalf("%s: VictoriaLogs got the query %q, want %q", method, gotQuery, datasourceQuery)
		}
		if gotContentType != "" {
			t.Fatalf("%s: VictoriaLogs got Content-Type %q, want none", method, gotContentType)
		}
	}
}

const (
	secretQueryParam  = "token=secret"
	secretLogLine     = "password=hunter2"
	vlErrorBodyPrefix = "cannot parse query: "
)

// closedServerURL returns an address where nothing listens, so a request to it fails to connect
func closedServerURL() string {
	srv := httptest.NewServer(http.NotFoundHandler())
	srv.Close()
	return srv.URL
}

// errorServer is a VictoriaLogs stand-in that answers every request with the status and the body
func errorServer(t *testing.T, status int, body string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestSendOnce(t *testing.T) {
	req, err := http.NewRequest(http.MethodGet, closedServerURL()+instantQueryPath+"?"+secretQueryParam, nil)
	if err != nil {
		t.Fatal(err)
	}
	_, err = sendOnce(http.DefaultClient, req)
	if err == nil {
		t.Fatal("sendOnce() returned no error for a closed address")
	}
	for _, urlPart := range []string{"secret", instantQueryPath} {
		if strings.Contains(err.Error(), urlPart) {
			t.Fatalf("error %q exposes the request URL: it contains %q", err, urlPart)
		}
	}
}

func TestCheckHealthHidesResponseBodyAndRequestURL(t *testing.T) {
	ctx := context.Background()
	f := func(datasourceURL, wantMessage string) {
		t.Helper()
		res, err := NewDatasource().CheckHealth(ctx, &backend.CheckHealthRequest{PluginContext: pluginContextFor(datasourceURL)})
		if err != nil {
			t.Fatal(err)
		}
		// The whole message is fixed: a text after it can be a part of the response body or of the network error
		if res.Status != backend.HealthStatusError || res.Message != wantMessage {
			t.Fatalf("CheckHealth() = %v %q, want the error %q", res.Status, res.Message, wantMessage)
		}
	}
	f(errorServer(t, http.StatusBadGateway, secretLogLine).URL, "VictoriaLogs or a proxy in front of it returned status 502 (Bad Gateway): the proxy cannot connect to VictoriaLogs")
	f(closedServerURL()+"/?tenant=7", "could not connect to VictoriaLogs")
}

func TestQueryErrorHasVictoriaLogsTextForOtherStatuses(t *testing.T) {
	const overloaded = "couldn't start executing the request in 10 seconds"
	srv := errorServer(t, http.StatusServiceUnavailable, overloaded)
	instance := newInstance(t, srv.URL, `{}`)

	f := func(isStream bool, wantText bool) {
		t.Helper()
		_, err := instance.datasourceQuery(context.Background(), &Query{Expr: "error"}, isStream)
		if err == nil {
			t.Fatal("datasourceQuery() returned no error for the 503 status")
		}
		if !strings.Contains(err.Error(), "503 (Service Unavailable)") {
			t.Fatalf("the error %q does not name the status", err)
		}
		if got := strings.Contains(err.Error(), overloaded); got != wantText {
			t.Fatalf("isStream=%t: the error %q has the text of VictoriaLogs: %t, want %t", isStream, err, got, wantText)
		}
	}
	f(false, true)
	// Grafana writes the error of live tailing to its log
	f(true, false)
}

func TestQueryErrorKeepsVictoriaLogsText(t *testing.T) {
	srv := errorServer(t, http.StatusBadRequest, vlErrorBodyPrefix+"unexpected token")
	di := newTenantInstance(t, srv.URL)

	_, err := di.datasourceQuery(context.Background(), &Query{Expr: "*"}, false)

	if err == nil || !strings.Contains(err.Error(), vlErrorBodyPrefix+"unexpected token") {
		t.Fatalf("datasourceQuery() error = %v, want the text of VictoriaLogs", err)
	}
}

func TestRunStreamErrorHidesVictoriaLogsText(t *testing.T) {
	ctx := context.Background()
	srv := errorServer(t, http.StatusBadRequest, vlErrorBodyPrefix+secretLogLine)
	d := NewDatasource()
	pluginCtx := pluginContextFor(srv.URL)
	const path = "request_id/ref_id/0-abc1234"
	if _, err := d.SubscribeStream(ctx, &backend.SubscribeStreamRequest{PluginContext: pluginCtx, Path: path}); err != nil {
		t.Fatal(err)
	}

	err := d.RunStream(ctx, &backend.RunStreamRequest{
		PluginContext: pluginCtx,
		Path:          path,
		Data:          json.RawMessage(`{"expr":"*","refId":"A"}`),
	}, backend.NewStreamSender(&mockStreamSender{packets: []json.RawMessage{}}))

	if err == nil || !strings.Contains(err.Error(), "VictoriaLogs returned status 400") {
		t.Fatalf("RunStream() error = %v, want the status of VictoriaLogs", err)
	}
	if strings.Contains(err.Error(), secretLogLine) {
		t.Fatalf("error %q has the text that VictoriaLogs sent", err)
	}
}

func TestQueryErrorKeepsVictoriaLogsErrorField(t *testing.T) {
	srv := errorServer(t, http.StatusUnprocessableEntity, `{"status":"error","error":"`+vlErrorBodyPrefix+`unexpected token"}`)
	di := newTenantInstance(t, srv.URL)

	_, err := di.datasourceQuery(context.Background(), &Query{Expr: "*"}, false)

	if err == nil || !strings.Contains(err.Error(), vlErrorBodyPrefix+"unexpected token") {
		t.Fatalf("datasourceQuery() error = %v, want the error field of VictoriaLogs", err)
	}
}

func TestRunStreamErrorHidesLogLine(t *testing.T) {
	ctx := context.Background()
	srv := errorServer(t, http.StatusOK, `{"_msg":"`+secretLogLine+`","_time":"not a time"}`)
	d := NewDatasource()
	pluginCtx := pluginContextFor(srv.URL)
	const path = "request_id/ref_id/0-abc1234"
	if _, err := d.SubscribeStream(ctx, &backend.SubscribeStreamRequest{PluginContext: pluginCtx, Path: path}); err != nil {
		t.Fatal(err)
	}

	err := d.RunStream(ctx, &backend.RunStreamRequest{
		PluginContext: pluginCtx,
		Path:          path,
		Data:          json.RawMessage(`{"expr":"*","refId":"A"}`),
	}, backend.NewStreamSender(&mockStreamSender{packets: []json.RawMessage{}}))

	if !errors.Is(err, errLiveTailingResponse) {
		t.Fatalf("RunStream() error = %v, want %v", err, errLiveTailingResponse)
	}
	for _, hidden := range []string{secretLogLine, "not a time"} {
		if strings.Contains(err.Error(), hidden) {
			t.Fatalf("error %q has a part of the log line: %q", err, hidden)
		}
	}
}

func TestURLParseErrorHidesDatasourceURL(t *testing.T) {
	const invalidURL = "http://vl:94 28/?token=secret"
	_, err := newURL(invalidURL, instantQueryPath, false)
	if err == nil {
		t.Fatal("newURL() returned no error for an invalid URL")
	}
	if strings.Contains(err.Error(), "secret") {
		t.Fatalf("error %q exposes the datasource URL", err)
	}
}

const browserAcceptEncoding = "gzip, deflate, br, zstd"

// withBrowserAcceptEncoding makes the HTTP client send the Accept-Encoding of a browser, as the plugin SDK
// does for a resource call: it adds the header only when the request does not have it
func withBrowserAcceptEncoding(ctx context.Context) context.Context {
	forward := func(opts httpclient.Options, next http.RoundTripper) http.RoundTripper {
		if !opts.ForwardHTTPHeaders {
			return next
		}
		return httpclient.RoundTripperFunc(func(req *http.Request) (*http.Response, error) {
			if req.Header.Get("Accept-Encoding") == "" {
				req.Header.Set("Accept-Encoding", browserAcceptEncoding)
			}
			return next.RoundTrip(req)
		})
	}
	return httpclient.WithContextualMiddleware(ctx, httpclient.MiddlewareFunc(forward))
}

// gzipProxy is a VictoriaLogs stand-in behind a proxy that compresses the responses
type gzipProxy struct {
	*httptest.Server
	mu             sync.Mutex
	acceptEncoding string
}

// newGzipProxy answers every path with the status and the body. It gzips the body when the request accepts gzip
func newGzipProxy(t *testing.T, status int, body string) *gzipProxy {
	t.Helper()
	proxy := &gzipProxy{}
	proxy.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		acceptEncoding := r.Header.Get("Accept-Encoding")
		proxy.mu.Lock()
		proxy.acceptEncoding = acceptEncoding
		proxy.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if !strings.Contains(acceptEncoding, "gzip") {
			w.WriteHeader(status)
			_, _ = w.Write([]byte(body))
			return
		}
		w.Header().Set("Content-Encoding", "gzip")
		w.WriteHeader(status)
		zw := gzip.NewWriter(w)
		_, _ = zw.Write([]byte(body))
		_ = zw.Close()
	}))
	t.Cleanup(proxy.Close)
	return proxy
}

func (proxy *gzipProxy) gotAcceptEncoding() string {
	proxy.mu.Lock()
	defer proxy.mu.Unlock()
	return proxy.acceptEncoding
}

func gunzip(t *testing.T, data []byte) string {
	t.Helper()
	zr, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("the body is not gzip: %s", err)
	}
	text, err := io.ReadAll(zr)
	if err != nil {
		t.Fatalf("failed to read the gzip body: %s", err)
	}
	return string(text)
}

// callResourceFromBrowser calls the handler as Grafana does for a request of a browser
func callResourceFromBrowser(handler http.HandlerFunc, method, target, body, datasourceURL string) *httptest.ResponseRecorder {
	ctx := backend.WithPluginContext(context.Background(), exportPluginContext(datasourceURL, tenantJSONData))
	req := httptest.NewRequest(method, target, strings.NewReader(body)).WithContext(withBrowserAcceptEncoding(ctx))
	rec := httptest.NewRecorder()
	handler(rec, req)
	return rec
}

const tenantIDsBody = `[{"account_id":7,"project_id":9}]`

func TestTenantIDsPassCompressedBodyToBrowser(t *testing.T) {
	proxy := newGzipProxy(t, http.StatusOK, tenantIDsBody)

	rec := callResourceFromBrowser(NewDatasource().VLAPITenantIDs, http.MethodGet, tenantIDsTarget, "", proxy.URL)

	if rec.Code != http.StatusOK {
		t.Fatalf("got status %d, want %d", rec.Code, http.StatusOK)
	}
	if got := rec.Header().Get("Content-Encoding"); got != "gzip" {
		t.Fatalf("got Content-Encoding %q, want gzip", got)
	}
	if got := gunzip(t, rec.Body.Bytes()); got != tenantIDsBody {
		t.Fatalf("got body %q, want %q", got, tenantIDsBody)
	}
}

func TestTenantIDsWithoutBrowserAcceptEncoding(t *testing.T) {
	proxy := newGzipProxy(t, http.StatusOK, tenantIDsBody)
	rec := httptest.NewRecorder()
	ctx := backend.WithPluginContext(context.Background(), exportPluginContext(proxy.URL, tenantJSONData))
	req := httptest.NewRequest(http.MethodGet, tenantIDsTarget, nil).WithContext(ctx)

	NewDatasource().VLAPITenantIDs(rec, req)

	// net/http asks for gzip and unpacks the body when the request has no Accept-Encoding
	if got := proxy.gotAcceptEncoding(); got != "gzip" {
		t.Fatalf("VictoriaLogs got Accept-Encoding %q, want gzip", got)
	}
	if got := rec.Header().Get("Content-Encoding"); got != "" {
		t.Fatalf("got Content-Encoding %q, want none", got)
	}
	if got := rec.Body.String(); got != tenantIDsBody {
		t.Fatalf("got body %q, want %q", got, tenantIDsBody)
	}
}

func TestTenantIDsAreEmptyWhenUpstreamDeniesThePath(t *testing.T) {
	proxy := newGzipProxy(t, http.StatusForbidden, "access denied")

	rec := callResourceFromBrowser(NewDatasource().VLAPITenantIDs, http.MethodGet, tenantIDsTarget, "", proxy.URL)

	if rec.Code != http.StatusOK {
		t.Fatalf("got status %d, want %d", rec.Code, http.StatusOK)
	}
	if got := rec.Header().Get("Content-Encoding"); got != "" {
		t.Fatalf("got Content-Encoding %q, want none", got)
	}
	if got := rec.Body.String(); got != noTenantsBody {
		t.Fatalf("got body %q, want %q", got, noTenantsBody)
	}
}

func TestVLAPIQueryErrorHasTextOfCompressedBody(t *testing.T) {
	proxy := newGzipProxy(t, http.StatusBadRequest, "cannot parse query")

	rec := callResourceFromBrowser(NewDatasource().VLAPIQuery, http.MethodPost, fieldNamesTarget, `{"query":"*"}`, proxy.URL)

	const want = "VictoriaLogs or a proxy in front of it returned status 400 (Bad Request): cannot parse query"
	var payload struct {
		Message string `json:"message"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("the error response is not JSON: %s", err)
	}
	if payload.Message != want {
		t.Fatalf("got message %q, want %q", payload.Message, want)
	}
}
