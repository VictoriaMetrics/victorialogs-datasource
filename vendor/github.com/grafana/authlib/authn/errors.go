package authn

import (
	"errors"
	"fmt"

	"github.com/go-jose/go-jose/v4"
	josejson "github.com/go-jose/go-jose/v4/json"
	"github.com/go-jose/go-jose/v4/jwt"
)

var (
	ErrFetchingSigningKey = errors.New("unable to fetch signing keys")

	// Private error we wrap all other exported errors with
	errInvalidToken         = errors.New("invalid token")
	ErrParseToken           = fmt.Errorf("%w: failed to parse as jwt token", errInvalidToken)
	ErrExpiredToken         = fmt.Errorf("%w: expired token", errInvalidToken)
	ErrInvalidTokenType     = fmt.Errorf("%w: invalid token type", errInvalidToken)
	ErrInvalidSigningKey    = fmt.Errorf("%w: unrecognized signing key", errInvalidToken)
	ErrInvalidAudience      = fmt.Errorf("%w: invalid audience", errInvalidToken)
	ErrMissingRequiredToken = fmt.Errorf("%w: missing required token", errInvalidToken)

	ErrMissingConfig                = errors.New("missing config")
	ErrMissingNamespace             = errors.New("missing required namespace")
	ErrMissingAudiences             = errors.New("missing required audiences")
	ErrMissingSubjectToken          = errors.New("missing required subject token")
	ErrInvalidExchangeResponse      = errors.New("invalid exchange response")
	ErrInvalidDeriveIDTokenResponse = errors.New("invalid derive id token response")
	ErrMutuallyExclusiveSubject     = errors.New("subject and subjectToken are mutually exclusive")
)

// invalidTokenErrs are verification errors that describe invalid credentials.
var invalidTokenErrs = []error{
	jose.ErrCryptoFailure, // Signature mismatch, including a key of the wrong type.
	jwt.ErrNotValidYet,
	jwt.ErrIssuedInTheFuture,
	jwt.ErrExpired,
	jwt.ErrInvalidAudience,
	jwt.ErrInvalidIssuer,
	jwt.ErrInvalidSubject,
	jwt.ErrInvalidID,
	jwt.ErrInvalidClaims,
	jwt.ErrInvalidContentType,
	jwt.ErrUnmarshalAudience,
	jwt.ErrUnmarshalNumericDate,
}

// IsUnauthenticatedErr reports whether err describes invalid credentials.
// Failures fetching signing keys, cancellation, and other operational errors
// are not authentication failures. Wrapped errors are supported.
func IsUnauthenticatedErr(err error) bool {
	if errors.Is(err, ErrFetchingSigningKey) {
		return false
	}
	if errors.Is(err, errInvalidToken) {
		return true
	}
	// go-jose uses its own JSON decoder for signed claims. Invalid JSON or
	// a claim with the wrong type is a bad token, not an authenticator failure.
	if _, ok := errors.AsType[*josejson.SyntaxError](err); ok {
		return true
	}
	if _, ok := errors.AsType[*josejson.UnmarshalTypeError](err); ok {
		return true
	}
	for _, target := range invalidTokenErrs {
		if errors.Is(err, target) {
			return true
		}
	}
	return false
}
