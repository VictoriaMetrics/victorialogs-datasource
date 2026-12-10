package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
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
		resp, err := newTenantInstance(t, rec.URL).openExport(ctx, rec.URL+instantQueryPath)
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

func TestSendWithoutURLInError(t *testing.T) {
	req, err := http.NewRequest(http.MethodGet, closedServerURL()+instantQueryPath+"?"+secretQueryParam, nil)
	if err != nil {
		t.Fatal(err)
	}
	_, err = sendWithoutURLInError(http.DefaultClient, req)
	if err == nil {
		t.Fatal("sendWithoutURLInError() returned no error for a closed address")
	}
	for _, urlPart := range []string{"secret", instantQueryPath} {
		if strings.Contains(err.Error(), urlPart) {
			t.Fatalf("error %q exposes the request URL: it contains %q", err, urlPart)
		}
	}
}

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

func TestCheckHealthHidesResponseBodyAndRequestURL(t *testing.T) {
	ctx := context.Background()
	f := func(datasourceURL, wantMessage string) {
		t.Helper()
		res, err := NewDatasource().CheckHealth(ctx, &backend.CheckHealthRequest{PluginContext: pluginContextFor(datasourceURL)})
		if err != nil {
			t.Fatal(err)
		}
		if res.Status != backend.HealthStatusError || !strings.Contains(res.Message, wantMessage) {
			t.Fatalf("CheckHealth() = %v %q, want an error containing %q", res.Status, res.Message, wantMessage)
		}
		for _, hidden := range []string{secretLogLine, "tenant", instantQueryPath} {
			if strings.Contains(res.Message, hidden) {
				t.Fatalf("message %q contains %q", res.Message, hidden)
			}
		}
	}
	f(errorServer(t, http.StatusBadGateway, secretLogLine).URL, "got response code 502 from VictoriaLogs")
	f(closedServerURL()+"/?tenant=7", "request error")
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
