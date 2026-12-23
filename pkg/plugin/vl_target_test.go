package plugin

import (
	"net/url"
	"testing"
)

func TestPostArgs(t *testing.T) {
	f := func(name string, settingsArgs, args url.Values, wantURLArgs, wantFormArgs string) {
		t.Helper()
		target := vlRequestTarget{settingsArgs: settingsArgs, args: args}
		urlArgs, formArgs := target.postArgs()
		if got := urlArgs.Encode(); got != wantURLArgs {
			t.Fatalf("%s: got URL args %q, want %q", name, got, wantURLArgs)
		}
		if got := formArgs.Encode(); got != wantFormArgs {
			t.Fatalf("%s: got form args %q, want %q", name, got, wantFormArgs)
		}
	}

	f("an arg of the settings stays in the URL",
		url.Values{"tenant": {"1"}},
		url.Values{"tenant": {"1"}, "query": {"error"}},
		"tenant=1", "query=error")
	f("an arg that the plugin adds goes to the form",
		nil,
		url.Values{"query": {"error"}, "limit": {"10"}},
		"", "limit=10&query=error")
	f("an arg of the settings that the plugin extends goes to the form with all its values",
		url.Values{"extra_filters": {"env:prod"}},
		url.Values{"extra_filters": {"env:prod", "level:error"}},
		"", "extra_filters=env%3Aprod&extra_filters=level%3Aerror")
	f("an arg of the settings that the plugin replaces goes to the form",
		url.Values{"limit": {"5"}},
		url.Values{"limit": {"10"}},
		"", "limit=10")
	f("a target without args has no URL args and no form",
		nil, nil, "", "")
}
