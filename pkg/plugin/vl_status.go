package plugin

import (
	"fmt"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

const errorBodyLimitBytes = 4096

// readTruncatedErrorBody reads the first errorBodyLimitBytes of an error response and trims the spaces around the text
func readTruncatedErrorBody(body io.Reader) (string, error) {
	text, err := io.ReadAll(io.LimitReader(body, errorBodyLimitBytes))
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(text)), nil
}

// readErrorText reads the text of an error response, without the compression of the body
func readErrorText(resp *http.Response) (string, error) {
	body, err := decodedBody(resp)
	if err != nil {
		return "", err
	}
	defer func() {
		_ = body.Close()
	}()
	return readTruncatedErrorBody(body)
}

const (
	urlLimitOfProxy       = "raise the URL limit of the proxy (nginx: large_client_header_buffers)"
	urlTooLongHintForGet  = "the request URL is too long (%d bytes). Select fewer variable values, set the HTTP method of the data source to POST, or " + urlLimitOfProxy
	urlTooLongHintForPost = "the request URL is too long (%d bytes). Make the query of the data source URL and the custom query parameters shorter, or " + urlLimitOfProxy
	redirectHint          = "the URL of the data source redirects to a different address, and this redirect drops the args of a POST request. Set the final address as the URL of the data source"
)

var statusHints = map[int]string{
	http.StatusUnauthorized:                "check the credentials of the data source",
	http.StatusForbidden:                   "the credentials of the data source have no access to this path or tenant",
	http.StatusRequestHeaderFieldsTooLarge: "the request URL or the request headers are too long. Select fewer variable values, make the custom HTTP headers of the data source shorter, or raise the header limit of the proxy (nginx: large_client_header_buffers)",
	http.StatusBadGateway:                  "the proxy cannot connect to VictoriaLogs",
	http.StatusServiceUnavailable:          "VictoriaLogs or the proxy is not ready or has too much load",
	http.StatusGatewayTimeout:              "VictoriaLogs did not answer the proxy in time. Select a shorter time range, or raise the timeout of the proxy",
}

// statusHint returns the cause of the error status and the correction, or an empty string for a status without a hint
func statusHint(resp *http.Response) string {
	if hint, ok := statusHints[resp.StatusCode]; ok {
		return hint
	}
	if resp.Request == nil {
		return ""
	}
	isPost := resp.Request.Method == http.MethodPost
	isURLTooLong := resp.StatusCode == http.StatusRequestURITooLong
	urlBytes := len(resp.Request.URL.RequestURI())
	if isURLTooLong && isPost {
		return fmt.Sprintf(urlTooLongHintForPost, urlBytes)
	}
	if isURLTooLong {
		return fmt.Sprintf(urlTooLongHintForGet, urlBytes)
	}
	// keepFormArgs stops only a POST request at these statuses
	if isPost && dropsBodyOnRedirect(resp.StatusCode) {
		return redirectHint
	}
	return ""
}

// dropsBodyOnRedirect tells whether net/http follows the redirect status with a GET request without a body
func dropsBodyOnRedirect(statusCode int) bool {
	return statusCode == http.StatusMovedPermanently || statusCode == http.StatusFound || statusCode == http.StatusSeeOther
}

// statusError describes the error status of a response. The text has no request URL and no response body,
// so it can go to the Grafana log
func statusError(resp *http.Response) error {
	status := strconv.Itoa(resp.StatusCode)
	if name := http.StatusText(resp.StatusCode); name != "" {
		status = fmt.Sprintf("%d (%s)", resp.StatusCode, name)
	}
	hint := statusHint(resp)
	if hint == "" {
		return fmt.Errorf("VictoriaLogs or a proxy in front of it returned status %s", status)
	}
	return fmt.Errorf("VictoriaLogs or a proxy in front of it returned status %s: %s", status, hint)
}

// statusErrorWithBody adds the start of the response body to statusError. The body can
// have parts of the query and of the logs, so the text must not go to the Grafana log
func statusErrorWithBody(resp *http.Response) error {
	statusErr := statusError(resp)
	// The page of a redirect links to the new address, and its query can carry credentials
	isRedirect := resp.StatusCode >= http.StatusMultipleChoices && resp.StatusCode < http.StatusBadRequest
	if isRedirect || isHTMLPage(resp) {
		return statusErr
	}
	text, err := readErrorText(resp)
	if err != nil {
		backend.Logger.Debug("failed to read the error response of VictoriaLogs", "status", resp.StatusCode, "err", err.Error())
		return statusErr
	}
	if text == "" {
		return statusErr
	}
	return fmt.Errorf("%w: %s", statusErr, text)
}

// isHTMLPage tells whether a proxy sent its own error page. VictoriaLogs answers with plain text or JSON
func isHTMLPage(resp *http.Response) bool {
	mediaType, _, err := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	return err == nil && mediaType == "text/html"
}

// vlResponseError is an error response of VictoriaLogs. Its text is for the user: it can
// have parts of the query and of the logs, so it must not go to the Grafana log
type vlResponseError struct {
	statusCode int
	err        error
}

func newVLResponseError(statusCode int, err error) error {
	if err == nil {
		return nil
	}
	return &vlResponseError{statusCode: statusCode, err: err}
}

func (e *vlResponseError) Error() string {
	return e.err.Error()
}

// statusOnlyError returns the error without the text that VictoriaLogs sent
func (e *vlResponseError) statusOnlyError() error {
	return fmt.Errorf("VictoriaLogs returned status %d", e.statusCode)
}
