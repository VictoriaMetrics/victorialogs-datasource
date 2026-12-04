package plugin

import (
	"context"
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
