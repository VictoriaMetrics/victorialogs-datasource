import { ExampleGroup } from './types';

/** The query examples of the VictoriaLogs web UI (vmui): its quick start list and its four example sections */
export const EXAMPLE_GROUPS: ExampleGroup[] = [
  {
    title: 'Quick start',
    examples: [
      { text: '*', description: 'Match all entries' },
      { text: 'error', description: 'Match word' },
      { text: 'err*', description: 'Match prefix' },
      { text: '"connection refused"', description: 'Match phrase' },
      {
        text: 'error !("connection refused" OR reset)',
        description: 'Match word error, but exclude phrases or words in parentheses',
      },
      { text: 'level:in("error", "warn", "fatal")', description: 'Match exact field values' },
      { text: 'trace_id:*', description: 'Match entries with non-empty field' },
      { text: 'error | stats by (service.name) count()', description: 'Count errors by service name' },
    ],
  },
  {
    title: 'Search',
    examples: [
      { text: 'error | facets', description: 'Field Facets' },
      { text: '* | top 10 by (_stream)', description: 'Top Entries' },
      { text: '* | first 10 by (_time desc)', description: 'First Entries' },
      { text: '* | sort by (_time)', description: 'Data Sorting' },
      { text: '{app="nginx"} error', description: 'Stream Filter' },
      { text: '* | uniq by (ip)', description: 'Unique Values' },
    ],
  },
  {
    title: 'Formatting',
    examples: [
      { text: '* | fields _time, _stream, _msg', description: 'Field Selection' },
      { text: '* | format "request from <ip>:<port>" as _msg', description: 'Field Formatting' },
      { text: '* | rename host as server', description: 'Field Rename' },
      { text: '* | delete host, app', description: 'Field Deletion' },
      { text: '* | extract "user_id=<id>" from _msg', description: 'Data Extraction' },
    ],
  },
  {
    title: 'Time Series',
    examples: [
      { text: '* | stats by (_time:1m) count() as total', description: 'Count by Time' },
      { text: 'error | stats by (_time:1h) count() rows\n| sort by (_time)', description: 'Filtered Count by Time' },
      {
        text: '* | stats by (_time:5m)\n  count() if (error) as errors,\n  count() if (warn) as warnings',
        description: 'Conditional Stats',
      },
      { text: '* | stats by (_time:5m, host) count() as hits', description: 'Grouped Time Series' },
      {
        text: '* | stats by (_time:5m) count() as logs,\n  count() if (error) as errors\n| math errors / logs',
        description: 'Value Ratio by Time',
      },
    ],
  },
  {
    title: 'Aggregations',
    examples: [
      { text: '* | stats by (level) count() rows', description: 'Count by Field' },
      { text: '* | stats by (method) count() as hits\n| sort by (hits desc)', description: 'Top Values by Field' },
      { text: '* | stats by (request_size_bytes:10KB) count() rows', description: 'Numeric Buckets' },
      { text: '* | stats by (ip:/24) count() rows', description: 'IP Subnets' },
    ],
  },
];
