package plugin

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	formContentType = "application/x-www-form-urlencoded"
	// The limit of net/http, which a client with its own CheckRedirect does not apply
	maxRedirects = 10
)

// newVLRequest creates a request to VictoriaLogs with the args of the target.
// A POST request sends the args that the plugin sets in the form body: a proxy limits the length of the URL
func (di *DatasourceInstance) newVLRequest(ctx context.Context, method string, target vlRequestTarget) (*http.Request, error) {
	if method == http.MethodPost {
		return di.newVLFormRequest(ctx, target)
	}
	return di.newRequestWithHeaders(ctx, method, target.urlWithArgs(), nil)
}

func (di *DatasourceInstance) newVLFormRequest(ctx context.Context, target vlRequestTarget) (*http.Request, error) {
	urlArgs, formArgs := target.postArgs()
	form := strings.NewReader(formArgs.Encode())
	req, err := di.newRequestWithHeaders(ctx, http.MethodPost, target.urlWith(urlArgs), form)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", formContentType)
	return req, nil
}

// newRequestWithHeaders creates a request to rawURL and does not change its query. Every request to VictoriaLogs
// goes through it, so they all carry the multitenancy headers (AccountID, ProjectID) and the user-defined headers
func (di *DatasourceInstance) newRequestWithHeaders(ctx context.Context, method, rawURL string, body io.Reader) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, method, rawURL, body) // #nosec G704 -- the datasource settings set the host, and the callers set the path
	if err != nil {
		return nil, withoutRequestURL(err)
	}
	req.Header = di.grafanaSettings.CustomHeaders.Clone()
	return req, nil
}

// keepFormArgs stops at a redirect that changes a POST request with a form body to GET: net/http drops
// the body there, so VictoriaLogs gets the request without the args. The client then returns the redirect response
func keepFormArgs(req *http.Request, via []*http.Request) error {
	if len(via) >= maxRedirects {
		return fmt.Errorf("stopped after %d redirects", maxRedirects)
	}
	first := via[0]
	hasFormArgs := first.Method == http.MethodPost && first.ContentLength != 0
	if hasFormArgs && req.Method != http.MethodPost {
		return http.ErrUseLastResponse
	}
	return nil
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

// sendWithRetry sends the request with the HTTP method of the datasource settings. It sends the request
// one more time when the connection dropped: something between the plugin and VictoriaLogs can close it.
// The two attempts share one deadline, so the retry cannot make the wait longer.
// Use it for a request that is cheap to repeat. A heavy request, such as the logs export, uses sendOnce
func (di *DatasourceInstance) sendWithRetry(ctx context.Context, client *http.Client, target vlRequestTarget, deadline time.Time) (*http.Response, error) {
	resp, err := di.sendAttempt(ctx, client, target, deadline)
	if err == nil || errors.Is(err, errSlowResponse) || !isTrivialError(err) {
		return resp, err
	}
	resp, err = di.sendAttempt(ctx, client, target, deadline)
	if err == nil || errors.Is(err, errSlowResponse) || errors.Is(err, errBuildRequest) {
		return resp, err
	}
	return nil, fmt.Errorf("failed to make http request: %w", err)
}

// sendAttempt builds the request again for each attempt: the first attempt reads the form body
func (di *DatasourceInstance) sendAttempt(ctx context.Context, client *http.Client, target vlRequestTarget, deadline time.Time) (*http.Response, error) {
	req, err := di.newVLRequest(ctx, di.grafanaSettings.HTTPMethod, target)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", errBuildRequest, err)
	}
	return doWithFirstByteTimeout(client, req, deadline)
}
