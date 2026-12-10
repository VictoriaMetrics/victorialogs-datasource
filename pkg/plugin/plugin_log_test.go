package plugin

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/backend/log"
)

// logRecorder is a plugin logger that keeps each message with its arguments.
type logRecorder struct {
	mu      sync.Mutex
	entries []string
}

func (r *logRecorder) record(msg string, args ...any) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.entries = append(r.entries, msg+" "+fmt.Sprint(args...))
}

func (r *logRecorder) text() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return strings.Join(r.entries, "\n")
}

func (r *logRecorder) Debug(msg string, args ...any) { r.record(msg, args...) }
func (r *logRecorder) Info(msg string, args ...any)  { r.record(msg, args...) }
func (r *logRecorder) Warn(msg string, args ...any)  { r.record(msg, args...) }
func (r *logRecorder) Error(msg string, args ...any) { r.record(msg, args...) }

func (r *logRecorder) With(_ ...any) log.Logger                 { return r }
func (r *logRecorder) Level() log.Level                         { return log.Debug }
func (r *logRecorder) FromContext(_ context.Context) log.Logger { return r }

// newDatasourceWithRecordedLog returns a datasource and the recorder that gets the messages of each plugin logger
func newDatasourceWithRecordedLog(t *testing.T) (*Datasource, *logRecorder) {
	t.Helper()
	recorder := &logRecorder{}
	backendLogger, defaultLogger := backend.Logger, log.DefaultLogger
	backend.Logger, log.DefaultLogger = recorder, recorder
	t.Cleanup(func() {
		backend.Logger, log.DefaultLogger = backendLogger, defaultLogger
	})
	d := NewDatasource()
	d.logger = recorder
	return d, recorder
}

func runLiveTailing(t *testing.T, d *Datasource, datasourceURL string) {
	t.Helper()
	ctx := context.Background()
	pluginCtx := pluginContextFor(datasourceURL)
	const path = "request_id/ref_id/0-abc1234"
	if _, err := d.SubscribeStream(ctx, &backend.SubscribeStreamRequest{PluginContext: pluginCtx, Path: path}); err != nil {
		t.Fatal(err)
	}
	err := d.RunStream(ctx, &backend.RunStreamRequest{
		PluginContext: pluginCtx,
		Path:          path,
		Data:          json.RawMessage(`{"expr":"*","refId":"A"}`),
	}, backend.NewStreamSender(&mockStreamSender{packets: []json.RawMessage{}}))
	if err == nil {
		t.Fatal("RunStream() returned no error")
	}
}

func callResourceHandlerOf(handler http.HandlerFunc, target, body, datasourceURL string) {
	ctx := backend.WithPluginContext(context.Background(), pluginContextFor(datasourceURL))
	req := httptest.NewRequest(http.MethodPost, target, strings.NewReader(body)).WithContext(ctx)
	req.Header.Set("Content-Type", exportFormContentType)
	handler(httptest.NewRecorder(), req)
}

func TestPluginLogHasNoVictoriaLogsResponseText(t *testing.T) {
	ctx := context.Background()
	rejectedQuery := errorServer(t, http.StatusBadRequest, vlErrorBodyPrefix+secretLogLine)

	f := func(name string, call func(t *testing.T, d *Datasource)) {
		t.Helper()
		t.Run(name, func(t *testing.T) {
			d, recorder := newDatasourceWithRecordedLog(t)
			call(t, d)
			logText := recorder.text()
			if logText == "" {
				t.Fatal("the plugin wrote nothing to the log, the test does not record it")
			}
			if strings.Contains(logText, secretLogLine) {
				t.Fatalf("the plugin log has the text that VictoriaLogs sent:\n%s", logText)
			}
		})
	}

	f("query", func(t *testing.T, d *Datasource) {
		_, err := d.QueryData(ctx, &backend.QueryDataRequest{
			PluginContext: pluginContextFor(rejectedQuery.URL),
			Queries:       []backend.DataQuery{{RefID: "A", JSON: json.RawMessage(`{"expr":"*","refId":"A"}`)}},
		})
		if err != nil {
			t.Fatal(err)
		}
	})
	f("health check", func(t *testing.T, d *Datasource) {
		if _, err := d.CheckHealth(ctx, &backend.CheckHealthRequest{PluginContext: pluginContextFor(rejectedQuery.URL)}); err != nil {
			t.Fatal(err)
		}
	})
	f("live tailing, rejected query", func(t *testing.T, d *Datasource) {
		runLiveTailing(t, d, rejectedQuery.URL)
	})
	f("resource call", func(_ *testing.T, d *Datasource) {
		callResourceHandlerOf(d.VLAPIQuery, fieldNamesTarget, `{"query":"*"}`, rejectedQuery.URL)
	})
	f("logs export", func(_ *testing.T, d *Datasource) {
		callResourceHandlerOf(d.VLExportLogs, exportTarget, exportForm, rejectedQuery.URL)
	})
}

func TestPluginLogHasNoLiveTailingLogLine(t *testing.T) {
	brokenLine := errorServer(t, http.StatusOK, `{"_msg":"`+secretLogLine+`","_time":"not a time"}`)
	d, recorder := newDatasourceWithRecordedLog(t)

	runLiveTailing(t, d, brokenLine.URL)

	logText := recorder.text()
	for _, hidden := range []string{secretLogLine, "not a time"} {
		if strings.Contains(logText, hidden) {
			t.Fatalf("the plugin log has a part of the log line %q:\n%s", hidden, logText)
		}
	}
}
