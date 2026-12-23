package plugin

import (
	"compress/gzip"
	"compress/zlib"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/andybalholm/brotli"
	"github.com/klauspost/compress/zstd"
)

// RFC 9659 does not let an encoder of the zstd content coding use a window larger than 8 MB.
// The decoder rejects a frame with a larger window, so a small response cannot take much memory.
// See https://www.rfc-editor.org/rfc/rfc9659.html#section-3
const zstdMaxWindowBytes = 8 * 1024 * 1024

var errUnsupportedEncoding = errors.New("unsupported Content-Encoding")

// decodedBody returns the response body without the compression that the Content-Encoding header names.
// The caller closes the returned reader, and that does not close resp.Body
func decodedBody(resp *http.Response) (io.ReadCloser, error) {
	encoding := strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Encoding")))
	switch encoding {
	case "", "identity":
		return io.NopCloser(resp.Body), nil
	case "gzip", "x-gzip":
		return gzip.NewReader(resp.Body)
	case "deflate":
		// RFC 9110 defines the deflate coding as a zlib stream
		return zlib.NewReader(resp.Body)
	case "zstd":
		return newZstdReader(resp.Body)
	case "br":
		return io.NopCloser(brotli.NewReader(resp.Body)), nil
	}
	return nil, fmt.Errorf("%w: %q", errUnsupportedEncoding, encoding)
}

func newZstdReader(body io.Reader) (io.ReadCloser, error) {
	decoder, err := zstd.NewReader(body, zstd.WithDecoderMaxMemory(zstdMaxWindowBytes), zstd.WithDecoderConcurrency(1))
	if err != nil {
		return nil, err
	}
	return decoder.IOReadCloser(), nil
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
