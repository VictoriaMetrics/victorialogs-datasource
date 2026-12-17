package plugin

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"time"
)

// newVLRequest creates a request to VictoriaLogs. Every request goes through it, so they all
// carry the multitenancy headers (AccountID, ProjectID) and the user-defined headers.
func (di *DatasourceInstance) newVLRequest(ctx context.Context, method, reqURL string) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, method, reqURL, nil) // #nosec G704 -- the datasource settings set the host, and the callers set the path
	if err != nil {
		return nil, withoutRequestURL(err)
	}
	req.Header = di.grafanaSettings.CustomHeaders.Clone()
	return req, nil
}

// sendOnce sends the request to VictoriaLogs. The error it returns does not have the request URL
func sendOnce(client *http.Client, req *http.Request) (*http.Response, error) {
	resp, err := client.Do(req) // #nosec G704 -- the datasource settings set the host, and the callers set the path
	if err != nil {
		return nil, withoutRequestURL(err)
	}
	return resp, nil
}

// withoutRequestURL drops the request URL that net/http and net/url put into their errors: the query of
// the URL may carry credentials, and the error goes to the Grafana log and to the user
func withoutRequestURL(err error) error {
	var urlErr *url.Error
	if errors.As(err, &urlErr) {
		return urlErr.Err
	}
	return err
}

// errBuildRequest marks an error of newVLRequest. A resource handler answers it with the 400 status, not with 502
var errBuildRequest = errors.New("failed to create new request with context")

// noFirstByteDeadline is the deadline of a request that waits for the response headers without a limit
var noFirstByteDeadline time.Time

// sendWithRetry sends the request one more time when the connection dropped: something between
// the plugin and VictoriaLogs can close it. The two attempts share one deadline, so the retry cannot
// make the wait longer. Use it for a request that is cheap to repeat. A heavy request, such as
// the logs export, uses sendOnce
func (di *DatasourceInstance) sendWithRetry(ctx context.Context, client *http.Client, method, reqURL string, deadline time.Time) (*http.Response, error) {
	resp, err := di.sendAttempt(ctx, client, method, reqURL, deadline)
	if err == nil || errors.Is(err, errSlowResponse) || !isTrivialError(err) {
		return resp, err
	}
	resp, err = di.sendAttempt(ctx, client, method, reqURL, deadline)
	if err == nil || errors.Is(err, errSlowResponse) || errors.Is(err, errBuildRequest) {
		return resp, err
	}
	return nil, fmt.Errorf("failed to make http request: %w", err)
}

func (di *DatasourceInstance) sendAttempt(ctx context.Context, client *http.Client, method, reqURL string, deadline time.Time) (*http.Response, error) {
	req, err := di.newVLRequest(ctx, method, reqURL)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", errBuildRequest, err)
	}
	return doWithFirstByteTimeout(client, req, deadline)
}
