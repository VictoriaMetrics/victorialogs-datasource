package plugin

import (
	"fmt"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/grafana/grafana-plugin-sdk-go/data"

	"github.com/VictoriaMetrics/victorialogs-datasource/pkg/utils"
)

const (
	instantQueryPath    = "/select/logsql/query"
	tailQueryPath       = "/select/logsql/tail"
	statsQueryPath      = "/select/logsql/stats_query"
	statsQueryRangePath = "/select/logsql/stats_query_range"
	hitsQueryPath       = "/select/logsql/hits"
	defaultMaxLines     = 1000
	legendFormatAuto    = "__auto"
	metricsName         = "__name__"
	defaultInterval     = 15 * time.Second
)

// QueryType represents query type
type QueryType string

const (
	// QueryTypeInstant represents instant query type
	QueryTypeInstant QueryType = "instant"
	// QueryTypeStats represents stats query type
	QueryTypeStats QueryType = "stats"
	// QueryTypeStatsRange represents stats range query type
	QueryTypeStatsRange QueryType = "statsRange"
	// QueryTypeHits represents hits query type
	QueryTypeHits QueryType = "hits"
)

// Query represents backend query object
type Query struct {
	backend.DataQuery `json:"inline"`

	Expr               string    `json:"expr"`
	LegendFormat       string    `json:"legendFormat"`
	TimeInterval       string    `json:"timeInterval"`
	Interval           string    `json:"interval"`
	IntervalMs         int64     `json:"intervalMs"`
	MaxLines           int       `json:"maxLines"`
	Step               string    `json:"step"`
	Fields             []string  `json:"fields"`
	FieldsLimit        int       `json:"fieldsLimit"`
	QueryType          QueryType `json:"queryType"`
	ExtraFilters       string    `json:"extraFilters"`
	ExtraStreamFilters string    `json:"extraStreamFilters"`
	TimezoneOffset     string    `json:"timezoneOffset"`
	// FirstByteTimeoutMs is the budget for VictoriaLogs to start answering; the frontend sets
	// it on the requests it can replace with the bar-by-bar logs volume. Zero means no budget.
	FirstByteTimeoutMs int64 `json:"firstByteTimeoutMs"`
	// Direction is the sort order of a logs query with a limit: "asc" for the oldest matching
	// logs, "desc" for the most recent ones. Anything else leaves it to VictoriaLogs.
	Direction   string `json:"direction"`
	ForAlerting bool   `json:"-"`
}

// queryTarget calculates step and clear expression from template variables,
// and after builds the request target depends on query type
func (q *Query) queryTarget(rawURL string, queryParams string) (vlRequestTarget, error) {
	target, err := newSettingsTarget(rawURL, queryParams, q.apiPath())
	if err != nil {
		return vlRequestTarget{}, err
	}

	q.addExtraFilters(target.args)

	switch q.QueryType {
	case QueryTypeStats:
		q.setStatsQueryArgs(target.args)
	case QueryTypeStatsRange:
		minInterval, err := q.calculateMinInterval()
		if err != nil {
			return vlRequestTarget{}, fmt.Errorf("failed to calculate minimal interval: %w", err)
		}
		q.setStatsQueryRangeArgs(target.args, minInterval)
	case QueryTypeHits:
		minInterval, err := q.calculateMinInterval()
		if err != nil {
			return vlRequestTarget{}, fmt.Errorf("failed to calculate minimal interval: %w", err)
		}
		q.setHitsQueryArgs(target.args, minInterval)
	default:
		q.setInstantQueryArgs(target.args)
	}
	return target, nil
}

func (q *Query) apiPath() string {
	switch q.QueryType {
	case QueryTypeStats:
		return statsQueryPath
	case QueryTypeStatsRange:
		return statsQueryRangePath
	case QueryTypeHits:
		return hitsQueryPath
	default:
		return instantQueryPath
	}
}

// tailTarget prepares the request target for live tailing
func (q *Query) tailTarget(rawURL string, queryParams string) (vlRequestTarget, error) {
	target, err := newSettingsTarget(rawURL, queryParams, tailQueryPath)
	if err != nil {
		return vlRequestTarget{}, err
	}

	q.addExtraFilters(target.args)

	q.Expr = utils.ReplaceTemplateVariable(q.Expr, q.IntervalMs, q.TimeRange)
	target.args.Set("query", q.Expr)
	return target, nil
}

// addExtraFilters adds the filters of the query next to the filters from the datasource
// settings. VictoriaLogs applies every `extra_filters` and `extra_stream_filters` arg.
func (q *Query) addExtraFilters(params url.Values) {
	if q.ExtraFilters != "" {
		params.Add("extra_filters", q.ExtraFilters)
	}
	if q.ExtraStreamFilters != "" {
		params.Add("extra_stream_filters", q.ExtraStreamFilters)
	}
}

// sortDirection returns the `sort_direction` arg for VictoriaLogs, which rejects anything but
// "asc" and "desc". The direction comes from a saved dashboard or a provisioned query as is,
// so an unknown value falls back to the VictoriaLogs default instead of failing the query.
func (q *Query) sortDirection() string {
	switch direction := strings.ToLower(strings.TrimSpace(q.Direction)); direction {
	case "asc", "desc":
		return direction
	default:
		return ""
	}
}

// setInstantQueryArgs sets the args of an instant query
func (q *Query) setInstantQueryArgs(values url.Values) {
	if q.MaxLines <= 0 {
		q.MaxLines = defaultMaxLines
	}

	now := time.Now()
	if q.TimeRange.From.IsZero() {
		q.TimeRange.From = now.Add(-time.Minute * 5)
	}
	if q.TimeRange.To.IsZero() {
		q.TimeRange.To = now
	}

	q.Expr = utils.ReplaceTemplateVariable(q.Expr, q.IntervalMs, q.TimeRange)
	values.Set("query", q.Expr)
	values.Set("limit", strconv.Itoa(q.MaxLines))
	if sortDirection := q.sortDirection(); sortDirection != "" {
		values.Set("sort_direction", sortDirection)
	}
	values.Set("start", strconv.FormatInt(q.TimeRange.From.UnixNano(), 10))
	values.Set("end", strconv.FormatInt(q.TimeRange.To.UnixNano(), 10))
}

// setStatsQueryArgs sets the args for querying log stats
func (q *Query) setStatsQueryArgs(values url.Values) {
	now := time.Now()
	if q.TimeRange.From.IsZero() {
		q.TimeRange.From = now.Add(-time.Minute * 5)
	}
	if q.TimeRange.To.IsZero() {
		q.TimeRange.To = now
	}

	q.Expr = utils.ReplaceTemplateVariable(q.Expr, q.IntervalMs, q.TimeRange)

	values.Set("query", q.Expr)
	values.Set("start", strconv.FormatInt(q.TimeRange.From.UnixNano(), 10))
	values.Set("end", strconv.FormatInt(q.TimeRange.To.UnixNano(), 10))
	values.Set("time", strconv.FormatInt(q.TimeRange.To.UnixNano(), 10))
}

// setStatsQueryRangeArgs sets the args for querying log range stats
func (q *Query) setStatsQueryRangeArgs(values url.Values, minInterval time.Duration) {
	if q.MaxLines <= 0 {
		q.MaxLines = defaultMaxLines
	}

	now := time.Now()
	if q.TimeRange.From.IsZero() {
		q.TimeRange.From = now.Add(-time.Minute * 5)
	}
	if q.TimeRange.To.IsZero() {
		q.TimeRange.To = now
	}

	q.Expr = utils.ReplaceTemplateVariable(q.Expr, q.IntervalMs, q.TimeRange)

	step := q.Step
	if step == "" {
		step = utils.CalculateStep(minInterval, q.TimeRange, q.MaxDataPoints).String()
	}

	values.Set("query", q.Expr)
	values.Set("start", strconv.FormatInt(q.TimeRange.From.UnixNano(), 10))
	values.Set("end", strconv.FormatInt(q.TimeRange.To.UnixNano(), 10))
	values.Set("step", step)
	if q.TimezoneOffset != "" {
		values.Set("offset", q.TimezoneOffset)
	}
}

// setHitsQueryArgs sets the args for querying log hits
func (q *Query) setHitsQueryArgs(values url.Values, minInterval time.Duration) {
	now := time.Now()
	if q.TimeRange.From.IsZero() {
		q.TimeRange.From = now.Add(-time.Minute * 5)
	}
	if q.TimeRange.To.IsZero() {
		q.TimeRange.To = now
	}

	q.Expr = utils.ReplaceTemplateVariable(q.Expr, q.IntervalMs, q.TimeRange)

	step := q.Step
	if step == "" {
		step = utils.CalculateStep(minInterval, q.TimeRange, q.MaxDataPoints).String()
	}

	values.Set("query", q.Expr)
	values.Set("start", strconv.FormatInt(q.TimeRange.From.UnixNano(), 10))
	values.Set("end", strconv.FormatInt(q.TimeRange.To.UnixNano(), 10))
	values.Set("step", step)
	if q.TimezoneOffset != "" {
		values.Set("offset", q.TimezoneOffset)
	}
	for _, f := range q.Fields {
		values.Add("field", f)
	}
	if q.FieldsLimit > 0 {
		values.Set("fields_limit", strconv.Itoa(q.FieldsLimit))
	}
}

func (q *Query) addMetadataToMultiFrame(frame *data.Frame) {
	if len(frame.Fields) < 2 {
		return
	}

	customName := q.parseLegend(frame.Fields[1].Labels)
	if customName != "" {
		frame.Fields[1].Config = &data.FieldConfig{DisplayNameFromDS: customName}
	}

	frame.Name = customName
}

func (q *Query) addIntervalToFrame(frame *data.Frame) {
	if len(frame.Fields) > 0 && q.IntervalMs > 0 {
		if frame.Fields[0].Config == nil {
			frame.Fields[0].Config = &data.FieldConfig{}
		}
		frame.Fields[0].Config.Interval = float64(q.IntervalMs)
	}
}

var legendReplacer = regexp.MustCompile(`\{\{\s*(.+?)\s*\}\}`)

func (q *Query) parseLegend(labels data.Labels) string {

	switch {
	case q.LegendFormat == legendFormatAuto:
		return q.Expr
	case q.LegendFormat != "":
		result := legendReplacer.ReplaceAllStringFunc(q.LegendFormat, func(in string) string {
			labelName := strings.Replace(in, "{{", "", 1)
			labelName = strings.Replace(labelName, "}}", "", 1)
			labelName = strings.TrimSpace(labelName)
			if val, ok := labels[labelName]; ok {
				return val
			}
			return ""
		})
		if result == "" {
			return q.Expr
		}
		return result
	default:
		// If legend is empty brackets, use query expression
		legend := labelsToString(labels)
		if legend == "{}" {
			return q.Expr
		}
		return legend
	}
}

func labelsToString(labels data.Labels) string {
	if labels == nil {
		return "{}"
	}

	var labelStrings []string
	for label, value := range labels {
		if label == metricsName {
			continue
		}
		labelStrings = append(labelStrings, fmt.Sprintf("%s=%q", label, value))
	}

	var metricName string
	mn, ok := labels[metricsName]
	if ok {
		metricName = mn
	}

	if len(labelStrings) < 1 {
		return metricName
	}

	sort.Strings(labelStrings)
	lbs := strings.Join(labelStrings, ",")

	return fmt.Sprintf("%s{%s}", metricName, lbs)
}

// calculateMinInterval tries to calculate interval from requested params
// in duration representation or return error if
func (q *Query) calculateMinInterval() (time.Duration, error) {
	if utils.WithIntervalVariable(q.Interval) {
		q.Interval = ""
	}
	return utils.GetIntervalFrom(q.TimeInterval, q.Interval, q.IntervalMs, defaultInterval)
}
