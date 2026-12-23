package plugin

import (
	"fmt"
	"net/url"
	"slices"
)

// vlRequestTarget is the address and the args of a request to VictoriaLogs
type vlRequestTarget struct {
	url *url.URL
	// settingsArgs are the args from the query of the datasource URL and from the custom query parameters
	settingsArgs url.Values
	// args are all the args of the request: settingsArgs with the changes of the plugin
	args url.Values
}

// newURLTarget returns the target that has only the args from the query of u
func newURLTarget(u *url.URL) vlRequestTarget {
	return vlRequestTarget{url: u, settingsArgs: u.Query(), args: u.Query()}
}

// newSettingsTarget returns the target for apiPath with the args that the datasource settings set
func newSettingsTarget(datasourceURL, customQueryParams, apiPath string) (vlRequestTarget, error) {
	u, err := newURL(datasourceURL, apiPath, false)
	if err != nil {
		return vlRequestTarget{}, err
	}
	customArgs, err := url.ParseQuery(customQueryParams)
	if err != nil {
		return vlRequestTarget{}, fmt.Errorf("failed to parse query params: %s", err.Error())
	}
	target := newURLTarget(u)
	for name, values := range customArgs {
		for _, value := range values {
			target.settingsArgs.Add(name, value)
			target.args.Add(name, value)
		}
	}
	return target, nil
}

func (t vlRequestTarget) urlWith(args url.Values) string {
	u := *t.url
	u.RawQuery = args.Encode()
	return u.String()
}

func (t vlRequestTarget) urlWithArgs() string {
	return t.urlWith(t.args)
}

// postArgs divides the args of a POST request into the args of the URL and the args of the form body.
// The URL keeps only the args that the plugin did not change. A proxy can route by them, and they are short
func (t vlRequestTarget) postArgs() (url.Values, url.Values) {
	urlArgs := url.Values{}
	formArgs := url.Values{}
	for name, values := range t.args {
		if slices.Equal(values, t.settingsArgs[name]) {
			urlArgs[name] = values
			continue
		}
		formArgs[name] = values
	}
	return urlArgs, formArgs
}
