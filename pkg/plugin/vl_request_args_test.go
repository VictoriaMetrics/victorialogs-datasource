package plugin

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

const (
	postJSONData = `{"httpMethod":"POST","customQueryParameters":"tenant=1"}`
	getJSONData  = `{"httpMethod":"GET","customQueryParameters":"tenant=1"}`
)

// targetURL returns the URL that a GET request to the target has
func targetURL(target vlRequestTarget, err error) (string, error) {
	if err != nil {
		return "", err
	}
	return target.urlWithArgs(), nil
}

func urlTarget(t *testing.T, rawURL string) vlRequestTarget {
	t.Helper()
	u, err := url.Parse(rawURL)
	if err != nil {
		t.Fatal(err)
	}
	return newURLTarget(u)
}

func formOf(t *testing.T, req *http.Request) url.Values {
	t.Helper()
	if req.Body == nil {
		return url.Values{}
	}
	body, err := io.ReadAll(req.Body)
	if err != nil {
		t.Fatal(err)
	}
	form, err := url.ParseQuery(string(body))
	if err != nil {
		t.Fatal(err)
	}
	return form
}

// requireQueryInForm fails when a POST request to VictoriaLogs has the query in the URL and not in the form
func requireQueryInForm(t *testing.T, r *http.Request) {
	t.Helper()
	if r.URL.Query().Has("query") {
		t.Fatalf("the URL has the query: %q", r.URL.RawQuery)
	}
	if r.PostFormValue("query") == "" {
		t.Fatalf("the form has no query")
	}
}

func TestNewVLRequest(t *testing.T) {
	const datasourceURL = "http://vl:9428/prefix?token=abc"
	di := newTenantInstance(t, datasourceURL)

	type opts struct {
		method       string
		customParams string
		pluginArgs   url.Values
		wantURLArgs  url.Values
		wantFormArgs url.Values
	}
	f := func(name string, o opts) {
		t.Helper()
		t.Run(name, func(t *testing.T) {
			target, err := newSettingsTarget(datasourceURL, o.customParams, instantQueryPath)
			if err != nil {
				t.Fatal(err)
			}
			target.args.Set("query", "error")
			for name, values := range o.pluginArgs {
				for _, value := range values {
					target.args.Add(name, value)
				}
			}

			req, err := di.newVLRequest(context.Background(), o.method, target)
			if err != nil {
				t.Fatal(err)
			}

			if req.URL.Path != "/prefix"+instantQueryPath {
				t.Fatalf("got path %q", req.URL.Path)
			}
			if got := req.URL.Query().Encode(); got != o.wantURLArgs.Encode() {
				t.Fatalf("got URL args %q, want %q", got, o.wantURLArgs.Encode())
			}
			if got := formOf(t, req).Encode(); got != o.wantFormArgs.Encode() {
				t.Fatalf("got form args %q, want %q", got, o.wantFormArgs.Encode())
			}
			wantContentType := ""
			if o.method == http.MethodPost {
				wantContentType = formContentType
			}
			if got := req.Header.Get("Content-Type"); got != wantContentType {
				t.Fatalf("got Content-Type %q, want %q", got, wantContentType)
			}
			if got := req.Header.Get(accountIDHeader); got != "7" {
				t.Fatalf("got %s %q, want 7", accountIDHeader, got)
			}
		})
	}

	f("GET keeps all the args in the URL", opts{
		method:       http.MethodGet,
		customParams: "tenant=1",
		wantURLArgs:  url.Values{"token": {"abc"}, "tenant": {"1"}, "query": {"error"}},
		wantFormArgs: url.Values{},
	})
	f("POST sends the args of the plugin in the form", opts{
		method:       http.MethodPost,
		customParams: "tenant=1",
		wantURLArgs:  url.Values{"token": {"abc"}, "tenant": {"1"}},
		wantFormArgs: url.Values{"query": {"error"}},
	})
	f("POST without custom query parameters", opts{
		method:       http.MethodPost,
		wantURLArgs:  url.Values{"token": {"abc"}},
		wantFormArgs: url.Values{"query": {"error"}},
	})
	f("POST moves a custom parameter that the query changes to the form", opts{
		method:       http.MethodPost,
		customParams: "tenant=1&query=*",
		wantURLArgs:  url.Values{"token": {"abc"}, "tenant": {"1"}},
		wantFormArgs: url.Values{"query": {"error"}},
	})
	f("POST sends the filters of the settings and of the query together", opts{
		method:       http.MethodPost,
		customParams: `extra_filters={"env":"prod"}`,
		pluginArgs:   url.Values{"extra_filters": {`{"level":"error"}`}},
		wantURLArgs:  url.Values{"token": {"abc"}},
		wantFormArgs: url.Values{"query": {"error"}, "extra_filters": {`{"env":"prod"}`, `{"level":"error"}`}},
	})
	f("POST keeps the filters of the settings in the URL when the query has no filters", opts{
		method:       http.MethodPost,
		customParams: `extra_filters={"env":"prod"}`,
		wantURLArgs:  url.Values{"token": {"abc"}, "extra_filters": {`{"env":"prod"}`}},
		wantFormArgs: url.Values{"query": {"error"}},
	})
}

func TestNewVLRequestBuildsTheFormForEachAttempt(t *testing.T) {
	di := newTenantInstance(t, "http://vl:9428")
	target := urlTarget(t, "http://vl:9428"+instantQueryPath)
	target.args.Set("query", "error")

	for attempt := 1; attempt <= 2; attempt++ {
		req, err := di.newVLRequest(context.Background(), http.MethodPost, target)
		if err != nil {
			t.Fatal(err)
		}
		if got := formOf(t, req).Get("query"); got != "error" {
			t.Fatalf("attempt %d: got query %q in the form, want error", attempt, got)
		}
	}
}

type receivedRequest struct {
	method   string
	urlArgs  url.Values
	formArgs url.Values
}

// requestRecorder is a VictoriaLogs stand-in that keeps the last request to each path
type requestRecorder struct {
	*httptest.Server
	mu       sync.Mutex
	requests map[string]receivedRequest
}

func newRequestRecorder(t *testing.T) *requestRecorder {
	t.Helper()
	rec := &requestRecorder{requests: map[string]receivedRequest{}}
	rec.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseForm(); err != nil {
			t.Errorf("VictoriaLogs got a form that it cannot parse: %s", err)
		}
		rec.mu.Lock()
		rec.requests[r.URL.Path] = receivedRequest{method: r.Method, urlArgs: r.URL.Query(), formArgs: r.PostForm}
		rec.mu.Unlock()
		_, _ = w.Write([]byte(`{}`))
	}))
	t.Cleanup(rec.Close)
	return rec
}

func (rec *requestRecorder) requestTo(t *testing.T, path string) receivedRequest {
	t.Helper()
	rec.mu.Lock()
	defer rec.mu.Unlock()
	req, ok := rec.requests[path]
	if !ok {
		t.Fatalf("VictoriaLogs got no request to %s", path)
	}
	return req
}

func newInstance(t *testing.T, datasourceURL, jsonData string) *DatasourceInstance {
	t.Helper()
	settings := backend.DataSourceInstanceSettings{URL: datasourceURL, JSONData: []byte(jsonData)}
	instance, err := newDatasourceInstance(context.Background(), settings)
	if err != nil {
		t.Fatalf("newDatasourceInstance() error: %s", err)
	}
	return instance.(*DatasourceInstance)
}

func TestRequestsToVictoriaLogsSendArgsByHTTPMethod(t *testing.T) {
	ctx := context.Background()
	const fieldsQueryBody = `{"query":"error","start":"1","end":"2","field":"level"}`
	const fieldValuesPath = "/select/logsql/field_values"

	sendQuery := func(query *Query, isTail bool) func(t *testing.T, datasourceURL, jsonData string) {
		return func(t *testing.T, datasourceURL, jsonData string) {
			body, err := newInstance(t, datasourceURL, jsonData).datasourceQuery(ctx, query, isTail)
			if err == nil {
				_ = body.Close()
			}
		}
	}

	sendFieldsQuery := func(path string) func(t *testing.T, datasourceURL, jsonData string) {
		return func(t *testing.T, datasourceURL, jsonData string) {
			pluginCtx := backend.WithPluginContext(ctx, exportPluginContext(datasourceURL, jsonData))
			req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(fieldsQueryBody)).WithContext(pluginCtx)
			NewDatasource().VLAPIQuery(httptest.NewRecorder(), req)
		}
	}

	received := func(t *testing.T, path, jsonData string, send func(t *testing.T, datasourceURL, jsonData string)) receivedRequest {
		t.Helper()
		rec := newRequestRecorder(t)
		send(t, rec.URL, jsonData)
		return rec.requestTo(t, path)
	}

	// settingsArgs are the args that stay in the URL of a POST request
	f := func(name, path, settingsArgs string, send func(t *testing.T, datasourceURL, jsonData string)) {
		t.Helper()
		t.Run(name, func(t *testing.T) {
			get := received(t, path, getJSONData, send)
			if get.method != http.MethodGet {
				t.Fatalf("got method %s, want GET", get.method)
			}
			if !get.urlArgs.Has("query") {
				t.Fatalf("the URL args %q of GET have no query", get.urlArgs.Encode())
			}
			if len(get.formArgs) != 0 {
				t.Fatalf("GET has the form %q, want no form", get.formArgs.Encode())
			}

			post := received(t, path, postJSONData, send)
			if post.method != http.MethodPost {
				t.Fatalf("got method %s, want POST", post.method)
			}
			if got := post.urlArgs.Encode(); got != settingsArgs {
				t.Fatalf("got URL args %q of POST, want only %q from the datasource settings", got, settingsArgs)
			}
			wantForm := url.Values{}
			for name, values := range get.urlArgs {
				if !post.urlArgs.Has(name) {
					wantForm[name] = values
				}
			}
			if got := post.formArgs.Encode(); got != wantForm.Encode() {
				t.Fatalf("got the form %q, want %q: the args of GET without the args of the datasource settings", got, wantForm.Encode())
			}
		})
	}

	f("query", instantQueryPath, "tenant=1", sendQuery(&Query{Expr: "error"}, false))
	f("stats", statsQueryPath, "tenant=1", sendQuery(&Query{Expr: "error", QueryType: QueryTypeStats}, false))
	f("stats range", statsQueryRangePath, "tenant=1", sendQuery(&Query{Expr: "error", QueryType: QueryTypeStatsRange}, false))
	f("hits", hitsQueryPath, "tenant=1", sendQuery(&Query{Expr: "error", QueryType: QueryTypeHits}, false))
	f("live tail", tailQueryPath, "tenant=1", sendQuery(&Query{Expr: "error"}, true))
	f("health check", instantQueryPath, "", func(t *testing.T, datasourceURL, jsonData string) {
		_, _ = checkHealthWithInstance(ctx, newInstance(t, datasourceURL, jsonData))
	})
	f("export", instantQueryPath, "tenant=1", func(t *testing.T, datasourceURL, jsonData string) {
		callExportHandler(http.MethodPost, exportTarget, exportForm, exportPluginContext(datasourceURL, jsonData))
	})
	f("field names", fieldNamesTarget, "", sendFieldsQuery(fieldNamesTarget))
	f("field values", fieldValuesPath, "", sendFieldsQuery(fieldValuesPath))
}

func TestFieldsQueryKeepsQueryOfDatasourceURL(t *testing.T) {
	f := func(jsonData, wantURLArgs, wantFormArgs string) {
		t.Helper()
		rec := newRequestRecorder(t)
		pluginCtx := backend.WithPluginContext(context.Background(), exportPluginContext(rec.URL+"?token=abc", jsonData))
		req := httptest.NewRequest(http.MethodPost, fieldNamesTarget, strings.NewReader(`{"query":"error"}`)).WithContext(pluginCtx)
		NewDatasource().VLAPIQuery(httptest.NewRecorder(), req)

		got := rec.requestTo(t, fieldNamesTarget)
		if got.urlArgs.Encode() != wantURLArgs || got.formArgs.Encode() != wantFormArgs {
			t.Fatalf("got URL args %q and form %q, want %q and %q", got.urlArgs.Encode(), got.formArgs.Encode(), wantURLArgs, wantFormArgs)
		}
	}

	f(getJSONData, "query=error&token=abc", "")
	f(postJSONData, "token=abc", "query=error")
}

// redirectingProxy answers the first request with the redirect status and the next requests with 200.
// It counts the requests and keeps the last one
type redirectingProxy struct {
	*httptest.Server
	mu       sync.Mutex
	requests int
	last     receivedRequest
}

func newRedirectingProxy(t *testing.T, redirectStatus int) *redirectingProxy {
	t.Helper()
	proxy := &redirectingProxy{}
	proxy.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		proxy.mu.Lock()
		proxy.requests++
		isFirst := proxy.requests == 1
		proxy.last = receivedRequest{method: r.Method, urlArgs: r.URL.Query(), formArgs: r.PostForm}
		proxy.mu.Unlock()
		if isFirst {
			w.Header().Set("Location", "/new-prefix"+r.URL.RequestURI())
			w.WriteHeader(redirectStatus)
			return
		}
		_, _ = w.Write([]byte(`{}`))
	}))
	t.Cleanup(proxy.Close)
	return proxy
}

func (proxy *redirectingProxy) received() (int, receivedRequest) {
	proxy.mu.Lock()
	defer proxy.mu.Unlock()
	return proxy.requests, proxy.last
}

func TestRedirectOfRequestToVictoriaLogs(t *testing.T) {
	send := func(t *testing.T, proxy *redirectingProxy, method string, args url.Values) *http.Response {
		t.Helper()
		instance := newInstance(t, proxy.URL, `{}`)
		target := urlTarget(t, proxy.URL+instantQueryPath)
		for name, values := range args {
			target.args[name] = values
		}
		req, err := instance.newVLRequest(context.Background(), method, target)
		if err != nil {
			t.Fatalf("newVLRequest() error: %s", err)
		}
		resp, err := sendOnce(instance.httpClient, req)
		if err != nil {
			t.Fatalf("the request failed: %s", err)
		}
		t.Cleanup(func() { _ = resp.Body.Close() })
		return resp
	}
	query := url.Values{"query": {"error"}}

	t.Run("POST with args stops at a redirect that drops the body", func(t *testing.T) {
		for _, status := range []int{http.StatusMovedPermanently, http.StatusFound, http.StatusSeeOther} {
			proxy := newRedirectingProxy(t, status)
			resp := send(t, proxy, http.MethodPost, query)
			if resp.StatusCode != status {
				t.Fatalf("got status %d, want %d", resp.StatusCode, status)
			}
			if requests, _ := proxy.received(); requests != 1 {
				t.Fatalf("status %d: VictoriaLogs got %d requests, want 1", status, requests)
			}
			text := statusError(resp).Error()
			if !strings.HasSuffix(text, redirectHint) {
				t.Fatalf("status %d: the text %q has no redirect hint", status, text)
			}
			if strings.Contains(text, "new-prefix") {
				t.Fatalf("status %d: the text %q has a part of the Location header", status, text)
			}
		}
	})

	t.Run("POST with args follows a redirect that keeps the body", func(t *testing.T) {
		for _, status := range []int{http.StatusTemporaryRedirect, http.StatusPermanentRedirect} {
			proxy := newRedirectingProxy(t, status)
			resp := send(t, proxy, http.MethodPost, query)
			requests, last := proxy.received()
			if resp.StatusCode != http.StatusOK || requests != 2 {
				t.Fatalf("status %d: got status %d after %d requests, want 200 after 2", status, resp.StatusCode, requests)
			}
			if last.method != http.MethodPost || last.formArgs.Get("query") != "error" {
				t.Fatalf("status %d: the redirected request is %s with the form %v", status, last.method, last.formArgs)
			}
		}
	})

	t.Run("GET follows a redirect with the args in the URL", func(t *testing.T) {
		proxy := newRedirectingProxy(t, http.StatusMovedPermanently)
		resp := send(t, proxy, http.MethodGet, query)
		requests, last := proxy.received()
		if resp.StatusCode != http.StatusOK || requests != 2 {
			t.Fatalf("got status %d after %d requests, want 200 after 2", resp.StatusCode, requests)
		}
		if last.urlArgs.Get("query") != "error" {
			t.Fatalf("the redirected request has the URL args %v", last.urlArgs)
		}
	})

	t.Run("POST without args follows a redirect", func(t *testing.T) {
		proxy := newRedirectingProxy(t, http.StatusMovedPermanently)
		resp := send(t, proxy, http.MethodPost, nil)
		if requests, _ := proxy.received(); resp.StatusCode != http.StatusOK || requests != 2 {
			t.Fatalf("got status %d after %d requests, want 200 after 2", resp.StatusCode, requests)
		}
	})
}
