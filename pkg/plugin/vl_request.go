package plugin

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

const errorBodyLimitBytes = 4096

// sendWithoutURLInError sends the request to VictoriaLogs. The error it returns does not have the request URL
func sendWithoutURLInError(client *http.Client, req *http.Request) (*http.Response, error) {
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

// vlStatusError describes a response of VictoriaLogs with an error status. It has the text of the body
// when the plugin can read it, and only the status when it cannot
func vlStatusError(resp *http.Response) error {
	statusErr := fmt.Errorf("VictoriaLogs returned status %d", resp.StatusCode)
	text, err := readErrorText(resp)
	if err != nil {
		backend.Logger.Debug("failed to read the error response of VictoriaLogs", "status", resp.StatusCode, "err", err.Error())
		return statusErr
	}
	return fmt.Errorf("%w: %s", statusErr, text)
}

// copyVLResponse sends a successful response of VictoriaLogs to the browser as it is. A compressed body
// stays compressed, and the Content-Encoding header tells the browser to unpack it
func copyVLResponse(rw http.ResponseWriter, resp *http.Response) error {
	rw.Header().Set("Content-Type", resp.Header.Get("Content-Type"))
	if contentEncoding := resp.Header.Get("Content-Encoding"); contentEncoding != "" {
		rw.Header().Set("Content-Encoding", contentEncoding)
	}
	rw.WriteHeader(http.StatusOK)
	_, err := io.Copy(rw, resp.Body)
	return err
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
