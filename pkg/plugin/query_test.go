package plugin

import (
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

func TestQuery_queryTarget(t *testing.T) {
	type opts struct {
		RefID              string
		Expr               string
		MaxLines           int
		TimeRange          backend.TimeRange
		QueryType          QueryType
		ExtraFilters       string
		ExtraStreamFilters string
		TimezoneOffset     string
		Fields             []string
		FieldsLimit        int
		Direction          string
		rawURL             string
		queryParams        string
		want               string
		wantErr            bool
	}

	f := func(opts opts) {
		t.Helper()
		q := &Query{
			DataQuery: backend.DataQuery{
				RefID:     opts.RefID,
				TimeRange: opts.TimeRange,
			},
			Expr:               opts.Expr,
			MaxLines:           opts.MaxLines,
			QueryType:          opts.QueryType,
			ExtraFilters:       opts.ExtraFilters,
			ExtraStreamFilters: opts.ExtraStreamFilters,
			TimezoneOffset:     opts.TimezoneOffset,
			Fields:             opts.Fields,
			FieldsLimit:        opts.FieldsLimit,
			Direction:          opts.Direction,
		}
		got, err := targetURL(q.queryTarget(opts.rawURL, opts.queryParams))
		if (err != nil) != opts.wantErr {
			t.Errorf("queryTarget() error = %v, wantErr %v", err, opts.wantErr)
			return
		}
		if got != opts.want {
			t.Errorf("queryTarget() got = %v, want %v", got, opts.want)
		}
	}

	// empty values
	o := opts{
		RefID:     "1",
		QueryType: QueryTypeInstant,
		wantErr:   true,
	}
	f(o)

	// empty values stats
	o = opts{
		RefID:     "1",
		QueryType: QueryTypeStats,
		wantErr:   true,
	}
	f(o)

	// empty values stats range
	o = opts{
		RefID:     "1",
		QueryType: QueryTypeStatsRange,
		wantErr:   true,
	}
	f(o)

	// has rawURL without params
	o = opts{
		RefID: "1",
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType: QueryTypeInstant,
		rawURL:    "http://127.0.0.1:9428",
		want:      "http://127.0.0.1:9428/select/logsql/query?end=1609462800000000000&limit=1000&query=&start=1609459200000000000",
	}
	f(o)

	// has rawURL without params stats
	o = opts{
		RefID: "1",
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType: QueryTypeStats,
		rawURL:    "http://127.0.0.1:9428",
		want:      "http://127.0.0.1:9428/select/logsql/stats_query?end=1609462800000000000&query=&start=1609459200000000000&time=1609462800000000000",
		wantErr:   false,
	}
	f(o)

	// has rawURL without params stats range
	o = opts{
		RefID: "1",
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType: QueryTypeStatsRange,
		rawURL:    "http://127.0.0.1:9428",
		want:      "http://127.0.0.1:9428/select/logsql/stats_query_range?end=1609462800000000000&query=&start=1609459200000000000&step=15s",
	}
	f(o)

	// has expression and max lines
	o = opts{
		RefID:    "1",
		Expr:     "_time:1s",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType: QueryTypeInstant,
		rawURL:    "http://127.0.0.1:9428",
		want:      "http://127.0.0.1:9428/select/logsql/query?end=1609462800000000000&limit=10&query=_time%3A1s&start=1609459200000000000",
	}
	f(o)

	// has sort direction: passed next to the limit it applies to
	o = opts{
		RefID:     "1",
		Expr:      "_time:1s",
		MaxLines:  10,
		Direction: "asc",
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType: QueryTypeInstant,
		rawURL:    "http://127.0.0.1:9428",
		want:      "http://127.0.0.1:9428/select/logsql/query?end=1609462800000000000&limit=10&query=_time%3A1s&sort_direction=asc&start=1609459200000000000",
	}
	f(o)

	// has sort direction in another case: normalized, VictoriaLogs accepts only asc and desc
	o = opts{
		RefID:     "1",
		Expr:      "_time:1s",
		MaxLines:  10,
		Direction: " DESC ",
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType: QueryTypeInstant,
		rawURL:    "http://127.0.0.1:9428",
		want:      "http://127.0.0.1:9428/select/logsql/query?end=1609462800000000000&limit=10&query=_time%3A1s&sort_direction=desc&start=1609459200000000000",
	}
	f(o)

	// has unknown sort direction: dropped, so VictoriaLogs applies its default instead of failing
	o = opts{
		RefID:     "1",
		Expr:      "_time:1s",
		MaxLines:  10,
		Direction: "backward",
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType: QueryTypeInstant,
		rawURL:    "http://127.0.0.1:9428",
		want:      "http://127.0.0.1:9428/select/logsql/query?end=1609462800000000000&limit=10&query=_time%3A1s&start=1609459200000000000",
	}
	f(o)

	// has expression and max lines stats
	o = opts{
		RefID:    "1",
		Expr:     "_time:1s | stats by(type) count()",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType: QueryTypeStats,
		rawURL:    "http://127.0.0.1:9428",
		want:      "http://127.0.0.1:9428/select/logsql/stats_query?end=1609462800000000000&query=_time%3A1s+%7C+stats+by%28type%29+count%28%29&start=1609459200000000000&time=1609462800000000000",
	}
	f(o)

	// has expression and max lines stats
	o = opts{
		RefID:    "1",
		Expr:     "_time:1s | stats by(type) count()",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType: QueryTypeStatsRange,
		rawURL:    "http://127.0.0.1:9428",
		want:      "http://127.0.0.1:9428/select/logsql/stats_query_range?end=1609462800000000000&query=_time%3A1s+%7C+stats+by%28type%29+count%28%29&start=1609459200000000000&step=15s",
	}
	f(o)

	// has expression and max lines, with queryParams
	o = opts{
		RefID:    "1",
		Expr:     "_time:1s and syslog",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType:   QueryTypeInstant,
		rawURL:      "http://127.0.0.1:9428",
		queryParams: "a=1&b=2",
		want:        "http://127.0.0.1:9428/select/logsql/query?a=1&b=2&end=1609462800000000000&limit=10&query=_time%3A1s+and+syslog&start=1609459200000000000",
	}
	f(o)

	// has expression and max lines, with queryParams
	o = opts{
		RefID:    "1",
		Expr:     "_time:1s and syslog | stats by(type) count()",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType:   QueryTypeStats,
		rawURL:      "http://127.0.0.1:9428",
		queryParams: "a=1&b=2",
		want:        "http://127.0.0.1:9428/select/logsql/stats_query?a=1&b=2&end=1609462800000000000&query=_time%3A1s+and+syslog+%7C+stats+by%28type%29+count%28%29&start=1609459200000000000&time=1609462800000000000",
	}
	f(o)

	// has expression and max lines, with queryParams
	o = opts{
		RefID:    "1",
		Expr:     "_time:1s and syslog | stats by(type) count()",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType:   QueryTypeStatsRange,
		rawURL:      "http://127.0.0.1:9428",
		queryParams: "a=1&b=2",
		want:        "http://127.0.0.1:9428/select/logsql/stats_query_range?a=1&b=2&end=1609462800000000000&query=_time%3A1s+and+syslog+%7C+stats+by%28type%29+count%28%29&start=1609459200000000000&step=15s",
	}
	f(o)

	// stats query without time field: time range is passed via start/end params,
	// not injected into the query, so the query is left untouched
	o = opts{
		RefID:    "1",
		Expr:     "* and syslog | stats by(type) count()",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType:   QueryTypeStats,
		rawURL:      "http://127.0.0.1:9428",
		queryParams: "a=1&b=2",
		want:        "http://127.0.0.1:9428/select/logsql/stats_query?a=1&b=2&end=1609462800000000000&query=%2A+and+syslog+%7C+stats+by%28type%29+count%28%29&start=1609459200000000000&time=1609462800000000000",
	}
	f(o)

	// stats query with a top-level OR: previously the time range used to be
	// injected as a `_time:[...]` prefix without parentheses, which bound only
	// to the first OR branch and disabled time-based block skipping on
	// VictoriaLogs, causing full-retention scans. Passing start/end as params
	// instead avoids the query rewrite entirely and scopes the whole query.
	o = opts{
		RefID:    "1",
		Expr:     `level:error OR level:critical OR level:"ERROR" | stats count() as _count`,
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType: QueryTypeStats,
		rawURL:    "http://127.0.0.1:9428",
		want:      "http://127.0.0.1:9428/select/logsql/stats_query?end=1609462800000000000&query=level%3Aerror+OR+level%3Acritical+OR+level%3A%22ERROR%22+%7C+stats+count%28%29+as+_count&start=1609459200000000000&time=1609462800000000000",
	}
	f(o)

	// empty values hits
	o = opts{
		RefID:     "1",
		QueryType: QueryTypeHits,
		wantErr:   true,
	}
	f(o)

	// has rawURL without params for hits
	o = opts{
		RefID: "1",
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType: QueryTypeHits,
		rawURL:    "http://127.0.0.1:9429",
		want:      "http://127.0.0.1:9429/select/logsql/hits?end=1609462800000000000&query=&start=1609459200000000000&step=15s",
	}
	f(o)

	// hits grouped by a field with a limit on the number of groups
	o = opts{
		RefID: "1",
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType:   QueryTypeHits,
		Fields:      []string{"container_name"},
		FieldsLimit: 20,
		rawURL:      "http://127.0.0.1:9429",
		want:        "http://127.0.0.1:9429/select/logsql/hits?end=1609462800000000000&field=container_name&fields_limit=20&query=&start=1609459200000000000&step=15s",
	}
	f(o)

	// has rawURL without params for hits
	o = opts{
		RefID: "1",
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType: QueryTypeHits,
		rawURL:    "http://127.0.0.1:9429",
		want:      "http://127.0.0.1:9429/select/logsql/hits?end=1609462800000000000&query=&start=1609459200000000000&step=15s",
	}
	f(o)

	// has rawURL without params for hist
	o = opts{
		RefID: "1",
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType: QueryTypeHits,
		rawURL:    "http://127.0.0.1:9429",
		want:      "http://127.0.0.1:9429/select/logsql/hits?end=1609462800000000000&query=&start=1609459200000000000&step=15s",
	}
	f(o)

	// has expression and max lines
	o = opts{
		RefID:    "1",
		Expr:     "_time:1s",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType: QueryTypeHits,
		rawURL:    "http://127.0.0.1:9429",
		want:      "http://127.0.0.1:9429/select/logsql/hits?end=1609462800000000000&query=_time%3A1s&start=1609459200000000000&step=15s",
	}
	f(o)

	// has expression and max lines stats
	o = opts{
		RefID:    "1",
		Expr:     "_time:1s | stats by(type) count()",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType: QueryTypeHits,
		rawURL:    "http://127.0.0.1:9429",
		want:      "http://127.0.0.1:9429/select/logsql/hits?end=1609462800000000000&query=_time%3A1s+%7C+stats+by%28type%29+count%28%29&start=1609459200000000000&step=15s",
	}
	f(o)

	// has expression and max lines stats
	o = opts{
		RefID:    "1",
		Expr:     "_time:1s | stats by(type) count()",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType:   QueryTypeHits,
		rawURL:      "http://127.0.0.1:9429",
		queryParams: "",
		want:        "http://127.0.0.1:9429/select/logsql/hits?end=1609462800000000000&query=_time%3A1s+%7C+stats+by%28type%29+count%28%29&start=1609459200000000000&step=15s",
	}
	f(o)

	// has expression and max lines, with queryParams for hits
	o = opts{
		RefID:    "1",
		Expr:     "_time:1s and syslog",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType: QueryTypeHits,
		rawURL:    "http://127.0.0.1:9429",
		want:      "http://127.0.0.1:9429/select/logsql/hits?end=1609462800000000000&query=_time%3A1s+and+syslog&start=1609459200000000000&step=15s",
	}
	f(o)

	// has expression and max lines, with queryParams for hits
	o = opts{
		RefID:    "1",
		Expr:     "_time:1s and syslog | stats by(type) count()",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType: QueryTypeHits,
		rawURL:    "http://127.0.0.1:9429",
		want:      "http://127.0.0.1:9429/select/logsql/hits?end=1609462800000000000&query=_time%3A1s+and+syslog+%7C+stats+by%28type%29+count%28%29&start=1609459200000000000&step=15s",
	}
	f(o)

	// has expression and max lines, with queryParams for hits
	o = opts{
		RefID:    "1",
		Expr:     "_time:1s and syslog | stats by(type) count()",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType: QueryTypeHits,
		rawURL:    "http://127.0.0.1:9429",
		want:      "http://127.0.0.1:9429/select/logsql/hits?end=1609462800000000000&query=_time%3A1s+and+syslog+%7C+stats+by%28type%29+count%28%29&start=1609459200000000000&step=15s",
	}
	f(o)

	// stats query without time field for hits
	o = opts{
		RefID:    "1",
		Expr:     "* and syslog | stats by(type) count()",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType: QueryTypeHits,
		rawURL:    "http://127.0.0.1:9429",
		want:      "http://127.0.0.1:9429/select/logsql/hits?end=1609462800000000000&query=%2A+and+syslog+%7C+stats+by%28type%29+count%28%29&start=1609459200000000000&step=15s",
	}
	f(o)

	// with extra filters
	o = opts{
		RefID:    "1",
		Expr:     "* and syslog | stats by(type) count()",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType:    QueryTypeHits,
		ExtraFilters: "key1:\"value1\" AND key2:\"value2\"",
		rawURL:       "http://127.0.0.1:9429",
		want:         "http://127.0.0.1:9429/select/logsql/hits?end=1609462800000000000&extra_filters=key1%3A%22value1%22+AND+key2%3A%22value2%22&query=%2A+and+syslog+%7C+stats+by%28type%29+count%28%29&start=1609459200000000000&step=15s",
	}
	f(o)

	// the extra filters of the query keep the extra filters from the datasource settings
	o = opts{
		RefID:    "1",
		Expr:     "*",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType:          QueryTypeHits,
		ExtraFilters:       "level:error",
		ExtraStreamFilters: `{app="nginx"}`,
		rawURL:             "http://127.0.0.1:9429",
		queryParams:        "extra_filters=env:prod&extra_stream_filters={dc=\"eu\"}",
		want:               "http://127.0.0.1:9429/select/logsql/hits?end=1609462800000000000&extra_filters=env%3Aprod&extra_filters=level%3Aerror&extra_stream_filters=%7Bdc%3D%22eu%22%7D&extra_stream_filters=%7Bapp%3D%22nginx%22%7D&query=%2A&start=1609459200000000000&step=15s",
	}
	f(o)

	// with empty extra filters
	o = opts{
		RefID:    "1",
		Expr:     "* and syslog | stats by(type) count()",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType: QueryTypeHits,
		rawURL:    "http://127.0.0.1:9429",
		want:      "http://127.0.0.1:9429/select/logsql/hits?end=1609462800000000000&query=%2A+and+syslog+%7C+stats+by%28type%29+count%28%29&start=1609459200000000000&step=15s",
	}
	f(o)

	// stats range with timezone offset
	o = opts{
		RefID:    "1",
		Expr:     "_time:1s | stats by(type) count()",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType:      QueryTypeStatsRange,
		TimezoneOffset: "2h",
		rawURL:         "http://127.0.0.1:9428",
		want:           "http://127.0.0.1:9428/select/logsql/stats_query_range?end=1609462800000000000&offset=2h&query=_time%3A1s+%7C+stats+by%28type%29+count%28%29&start=1609459200000000000&step=15s",
	}
	f(o)

	// stats range with negative timezone offset
	o = opts{
		RefID:    "1",
		Expr:     "_time:1s | stats by(type) count()",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType:      QueryTypeStatsRange,
		TimezoneOffset: "-5h30m",
		rawURL:         "http://127.0.0.1:9428",
		want:           "http://127.0.0.1:9428/select/logsql/stats_query_range?end=1609462800000000000&offset=-5h30m&query=_time%3A1s+%7C+stats+by%28type%29+count%28%29&start=1609459200000000000&step=15s",
	}
	f(o)

	// hits with timezone offset
	o = opts{
		RefID:    "1",
		Expr:     "_time:1s",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType:      QueryTypeHits,
		TimezoneOffset: "5h30m",
		rawURL:         "http://127.0.0.1:9429",
		want:           "http://127.0.0.1:9429/select/logsql/hits?end=1609462800000000000&offset=5h30m&query=_time%3A1s&start=1609459200000000000&step=15s",
	}
	f(o)

	// hits without timezone offset (empty string) - should not include offset param
	o = opts{
		RefID:    "1",
		Expr:     "_time:1s",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType:      QueryTypeHits,
		TimezoneOffset: "",
		rawURL:         "http://127.0.0.1:9429",
		want:           "http://127.0.0.1:9429/select/logsql/hits?end=1609462800000000000&query=_time%3A1s&start=1609459200000000000&step=15s",
	}
	f(o)

	// hits with fields_limit
	o = opts{
		RefID:    "1",
		Expr:     "_time:1s",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType:   QueryTypeHits,
		FieldsLimit: 101,
		rawURL:      "http://127.0.0.1:9429",
		want:        "http://127.0.0.1:9429/select/logsql/hits?end=1609462800000000000&fields_limit=101&query=_time%3A1s&start=1609459200000000000&step=15s",
	}
	f(o)

	// hits without fields_limit (zero value) - should not include fields_limit param
	o = opts{
		RefID:    "1",
		Expr:     "_time:1s",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType:   QueryTypeHits,
		FieldsLimit: 0,
		rawURL:      "http://127.0.0.1:9429",
		want:        "http://127.0.0.1:9429/select/logsql/hits?end=1609462800000000000&query=_time%3A1s&start=1609459200000000000&step=15s",
	}
	f(o)
}

func TestQuery_tailTarget(t *testing.T) {
	type opts struct {
		RefID              string
		Expr               string
		MaxLines           int
		TimeRange          backend.TimeRange
		QueryType          QueryType
		ExtraFilters       string
		ExtraStreamFilters string
		rawURL             string
		queryParams        string
		want               string
		wantErr            bool
	}
	f := func(opts opts) {
		t.Helper()
		q := &Query{
			DataQuery: backend.DataQuery{
				RefID:     opts.RefID,
				QueryType: string(opts.QueryType),
				TimeRange: opts.TimeRange,
			},
			Expr:               opts.Expr,
			MaxLines:           opts.MaxLines,
			ExtraFilters:       opts.ExtraFilters,
			ExtraStreamFilters: opts.ExtraStreamFilters,
		}
		got, err := targetURL(q.tailTarget(opts.rawURL, opts.queryParams))
		if (err != nil) != opts.wantErr {
			t.Errorf("tailTarget() error = %v, wantErr %v", err, opts.wantErr)
			return
		}
		if got != opts.want {
			t.Errorf("tailTarget() got = %v, want %v", got, opts.want)
		}
	}

	// empty values
	o := opts{
		RefID:     "1",
		QueryType: QueryTypeInstant,
		wantErr:   true,
	}
	f(o)

	// has rawURL without params
	o = opts{
		RefID: "1",
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType: QueryTypeInstant,
		rawURL:    "http://127.0.0.1:9428",
		want:      "http://127.0.0.1:9428/select/logsql/tail?query=",
	}
	f(o)

	// has expression and max lines
	o = opts{
		RefID:    "1",
		Expr:     "_time:1s",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType: QueryTypeInstant,
		rawURL:    "http://127.0.0.1:9428",
		want:      "http://127.0.0.1:9428/select/logsql/tail?query=_time%3A1s",
	}
	f(o)

	// has expression and max lines, with queryParams
	o = opts{
		RefID:    "1",
		Expr:     "_time:1s and syslog",
		MaxLines: 10,
		TimeRange: backend.TimeRange{
			From: time.Date(2021, 1, 1, 0, 0, 0, 0, time.UTC),
			To:   time.Date(2021, 1, 1, 1, 0, 0, 0, time.UTC),
		},
		QueryType:   QueryTypeInstant,
		rawURL:      "http://127.0.0.1:9428",
		queryParams: "a=1&b=2",
		want:        "http://127.0.0.1:9428/select/logsql/tail?a=1&b=2&query=_time%3A1s+and+syslog",
	}
	f(o)

	// with the extra filters of the query
	o = opts{
		RefID:              "1",
		Expr:               "*",
		QueryType:          QueryTypeInstant,
		ExtraFilters:       "level:error",
		ExtraStreamFilters: `{app="nginx"}`,
		rawURL:             "http://127.0.0.1:9428",
		want:               "http://127.0.0.1:9428/select/logsql/tail?extra_filters=level%3Aerror&extra_stream_filters=%7Bapp%3D%22nginx%22%7D&query=%2A",
	}
	f(o)

	// the extra filters of the query keep the extra filters from the datasource settings
	o = opts{
		RefID:              "1",
		Expr:               "*",
		QueryType:          QueryTypeInstant,
		ExtraFilters:       "level:error",
		ExtraStreamFilters: `{app="nginx"}`,
		rawURL:             "http://127.0.0.1:9428",
		queryParams:        "extra_filters=env:prod&extra_stream_filters={dc=\"eu\"}",
		want:               "http://127.0.0.1:9428/select/logsql/tail?extra_filters=env%3Aprod&extra_filters=level%3Aerror&extra_stream_filters=%7Bdc%3D%22eu%22%7D&extra_stream_filters=%7Bapp%3D%22nginx%22%7D&query=%2A",
	}
	f(o)
}
