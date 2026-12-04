import { firstValueFrom, of, throwError } from 'rxjs';
import { RunHelpers, TestScheduler } from 'rxjs/testing';

import {
  AdHocVariableFilter,
  CoreApp,
  DataFrame,
  DataQueryRequest,
  DataQueryResponse,
  DataSourceInstanceSettings,
  dateTimeForTimeZone,
  FieldType,
  LoadingState,
  LogLevel,
  SupplementaryQueryOptions,
  SupplementaryQueryType,
} from '@grafana/data';
import * as grafanaRuntime from '@grafana/runtime';
import { TemplateSrv } from '@grafana/runtime';

// eslint-disable-next-line jest/no-mocks-import
import { createDatasource } from './__mocks__/datasource';
import { LogLevelRuleType } from './configuration/LogLevelRules/types';
import { OpenTelemetryPreset } from './configuration/OpenTelemetryPreset/types';
import { LOGS_LIMIT_DEFAULT, LOGS_LIMIT_HARD_CAP, TEXT_FILTER_ALL_VALUE, VARIABLE_ALL_VALUE } from './constants';
import { VictoriaLogsDatasource } from './datasource';
import { slowQueryFrame } from './logsVolume/firstByteTimeout';
import { getIncrementalHitsLoadingRuns, IncrementalHitsLoadingJob } from './logsVolume/incrementalHitsLoadingRuns';
import { queryLogsVolume } from './logsVolumeLegacy';
import store from './store/store';
import { emptyLogsFrame } from './transformers/utils/frame/frameUtils';
import { AdHocFilter, AdHocFiltersMode, FilterActionType, Query, QueryType, SupportingQueryType, ToggleFilterAction } from './types';
import { buildExactLevelExprMap } from './utils/query/levelExpansion';
import { DERIVED_LEVEL_FIELD } from './utils/query/levelFormatPipes';
import { DAY_MS, HOUR_MS } from './utils/time/constants';

jest.mock('./logsVolumeLegacy', () => ({
  ...jest.requireActual('./logsVolumeLegacy'),
  queryLogsVolume: jest.fn(),
}));

const replaceMock = jest.fn().mockImplementation((a: string) => a);

const templateSrvStub = {
  replace: replaceMock,
  getVariables: jest.fn().mockReturnValue([]),
} as unknown as TemplateSrv;

beforeEach(() => {
  jest.clearAllMocks();
  // clearAllMocks does not reset implementations — restore the identity default
  // so per-test mockImplementation calls don't leak into the following tests
  replaceMock.mockImplementation((a: string) => a);
});

const RANGE_TO = Date.UTC(2026, 8, 21, 10, 0);

/** An Explore request whose range carries the UTC offset of its timezone, as Grafana builds it */
const makeExploreRequest = ({
  targets = [],
  spanMs = HOUR_MS,
  timezone = 'UTC',
}: { targets?: Query[]; spanMs?: number; timezone?: string } = {}): DataQueryRequest<Query> =>
  ({
    app: CoreApp.Explore,
    requestId: 'r1',
    interval: '1s',
    intervalMs: 1000,
    range: { from: dateTimeForTimeZone(timezone, RANGE_TO - spanMs), to: dateTimeForTimeZone(timezone, RANGE_TO), raw: { from: 'now-1h', to: 'now' } },
    scopedVars: {},
    targets,
    timezone,
    startTime: 0,
  }) as DataQueryRequest<Query>;

describe('VictoriaLogsDatasource', () => {
  let ds: VictoriaLogsDatasource;

  beforeEach(() => {
    ds = createDatasource(templateSrvStub);
  });

  describe('When interpolating variables', () => {
    let customVariable: any;
    beforeEach(() => {
      customVariable = {
        id: '',
        global: false,
        multi: false,
        includeAll: false,
        allValue: null,
        query: '',
        options: [],
        current: {},
        name: '',
        type: 'custom',
        label: null,
        skipUrlSync: false,
        index: -1,
        initLock: null,
      };
    });

    it('should return a number for numeric value', () => {
      expect(ds.interpolateQueryExpr(1000 as any, customVariable)).toEqual(1000);
    });

    it('should return a value escaped by stringify for one array element', () => {
      expect(ds.interpolateQueryExpr(['arg // for &  test " this string ` end test'] as any, customVariable)).toEqual('$_StartMultiVariable_arg // for &  test " this string ` end test_EndMultiVariable');
    });
  });

  describe('applyTemplateVariables', () => {
    it('escapes raw chip values when serialising extraFilters', () => {
      const result = ds.applyTemplateVariables(
        { expr: '_time:5m', refId: 'A', adHocFilters: [{ key: 'foo', operator: '=', value: 'a"b' }] },
        {}
      );
      expect(result.extraFilters).toBe('foo:="a\\"b"');
    });

    it('serialises a multi-value (one of) dashboard filter with its values', () => {
      const result = ds.applyTemplateVariables({ expr: '_time:5m', refId: 'A' }, {}, [
        { key: 'foo', operator: '=|', value: 'bar', values: ['bar', 'baz'] },
      ]);
      expect(result.extraFilters).toBe('foo:in("bar","baz")');
    });

    it('serialises a negated multi-value (not one of) dashboard filter with its values', () => {
      const result = ds.applyTemplateVariables({ expr: '_time:5m', refId: 'A' }, {}, [
        { key: 'foo', operator: '!=|', value: 'bar', values: ['bar', 'baz'] },
      ]);
      expect(result.extraFilters).toBe('!foo:in("bar","baz")');
    });

    it('should correctly substitute variable in expression using replace function', () => {
      const expr = '_stream:{app!~"$name"}';
      const variables = { name: 'bar' };
      replaceMock.mockImplementation(() => `_stream:{app!~"${variables.name}"}`);
      const interpolatedQuery = ds.applyTemplateVariables({ expr, refId: 'A' }, {});
      expect(interpolatedQuery.expr).toBe('_stream:{app!~"bar"}');
    });

    it('should retain the original query when no variables are present', () => {
      const expr = 'error';
      replaceMock.mockImplementation((input) => input);
      const interpolatedQuery = ds.applyTemplateVariables({ expr, refId: 'A' }, {});
      expect(interpolatedQuery.expr).toBe('error');
    });

    it('should substitute logical operators within the query', () => {
      const expr = '$severity AND _time:$time';
      const variables = { severity: 'error', time: '5m' };
      replaceMock.mockImplementation(() => `${variables.severity} AND _time:${variables.time}`);
      const interpolatedQuery = ds.applyTemplateVariables({ expr, refId: 'A' }, {});
      expect(interpolatedQuery.expr).toBe('error AND _time:5m');
    });

    it('should correctly replace variables within exact match functions', () => {
      const expr = 'log.level:exact("$level")';
      const variables = { level: 'error' };
      replaceMock.mockImplementation(() => `log.level:exact("${variables.level}")`);
      const interpolatedQuery = ds.applyTemplateVariables({ expr, refId: 'A' }, {});
      expect(interpolatedQuery.expr).toBe('log.level:exact("error")');
    });

    it('should not substitute undeclared variables', () => {
      const expr = '_stream:{app!~"$undeclaredVariable"}';
      replaceMock.mockImplementation((input) => input);
      const interpolatedQuery = ds.applyTemplateVariables({ expr, refId: 'A' }, {});
      expect(interpolatedQuery.expr).toBe(expr);
    });

    it('should leave the expression unchanged if the variable is not provided', () => {
      const scopedVars = {};
      const templateSrvMock = {
        replace: jest.fn((a: string) => a),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const replacedQuery = ds.applyTemplateVariables({ expr: 'foo: $var', refId: 'A' }, scopedVars);
      expect(replacedQuery.expr).toBe('foo: $var');
    });

    it('should replace $var with the string "bar" in the query', () => {
      const scopedVars = {
        var: { text: 'bar', value: 'bar' },
      };
      const templateSrvMock = {
        replace: jest.fn((a: string) => a?.replace('$var', '"bar"')),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const replacedQuery = ds.applyTemplateVariables({ expr: 'foo: $var', refId: 'A' }, scopedVars);
      expect(replacedQuery.expr).toBe('foo: "bar"');
    });

    it('should replace $var with an | expression for stream field when given an array of values', () => {
      const scopedVars = {
        var: { text: 'foo,bar', value: ['foo', 'bar'] },
      };
      const replaceValue = `$_StartMultiVariable_${scopedVars.var.value.join('_separator_')}_EndMultiVariable`;
      const templateSrvMock = {
        replace: jest.fn((a: string) => a?.replace('$var', replaceValue)),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const replacedQuery = ds.applyTemplateVariables({ expr: '_stream{val=~"$var"}', refId: 'A' }, scopedVars);
      expect(replacedQuery.expr).toBe('_stream{val=~"(foo|bar)"}');
    });

    describe('variable value inside a regexp filter', () => {
      const interpolate = (expr: string, value: string | string[]) => {
        const templateSrvMock = {
          replace: jest.fn((a: string, _scopedVars: unknown, format: (value: string | string[]) => string) =>
            a?.replace(/\$var\b/g, () => format(value))),
          getVariables: jest.fn().mockReturnValue([{ name: 'var', type: 'textbox', current: { value } }]),
        } as unknown as TemplateSrv;
        const ds = createDatasource(templateSrvMock);
        return ds.applyTemplateVariables({ expr, refId: 'A' }, {}).expr;
      };

      it.each([
        ['err', 'service:cpa _msg:~"(err)"'],
        ['"err\\bx a', 'service:cpa _msg:~"(\\"err\\\\bx a)"'],
        ['\\d{3}', 'service:cpa _msg:~"(\\\\d{3})"'],
        ['q"x\\.y `z', 'service:cpa _msg:~"(q\\"x\\\\.y `z)"'],
      ])('should escape the value %s as a LogsQL string', (value, expected) => {
        expect(interpolate('service:cpa _msg:~$var', value)).toBe(expected);
      });

      it('should escape the value inside the quotes written in the query', () => {
        expect(interpolate('_msg:~"$var"', '\\d"')).toBe('_msg:~"(\\\\d\\")"');
      });

      it('should escape the value inside a stream filter', () => {
        expect(interpolate('{app=~"$var"}', 'a\\.b')).toBe('{app=~"(a\\\\.b)"}');
      });

      it('should escape every value of a multi-value variable', () => {
        expect(interpolate('_msg:~$var', ['a\\.b', 'c"d'])).toBe('_msg:~"(a\\\\.b|c\\"d)"');
      });

      it('should build a list of values for the negative regexp filter', () => {
        expect(interpolate('_msg:!~$var', ['a\\.b', 'c"d'])).toBe('_msg:!~"(a\\\\.b|c\\"d)"');
        expect(interpolate('{app!~"$var"}', ['a', 'b'])).toBe('{app!~"(a|b)"}');
      });

      it('should interpolate a value with a line break', () => {
        expect(interpolate('_msg:"$var"', 'a\nb')).toBe('_msg:"a\\nb"');
      });

      it('should keep the value raw inside backticks', () => {
        expect(interpolate('_msg:~`$var`', '\\d"')).toBe('_msg:~`\\d"`');
      });

      it('should keep quoting values inside in()', () => {
        expect(interpolate('_msg:in($var)', ['a\\b', 'c"d'])).toBe('_msg:in("a\\\\b","c\\"d")');
      });
    });

    it('should replace $var with an OR expression when given an array of values', () => {
      const scopedVars = {
        var: { text: 'foo,bar', value: ['foo', 'bar'] },
      };
      const templateSrvMock = {
        replace: jest.fn((a: string) => a?.replace('$var', '("foo" OR "bar")')),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const replacedQuery = ds.applyTemplateVariables({ expr: 'foo: $var', refId: 'A' }, scopedVars);
      expect(replacedQuery.expr).toBe('foo: ("foo" OR "bar")');
    });

    it('should correctly substitute an IP address and port variable', () => {
      const scopedVars = {
        var: { text: '0.0.0.0:3000', value: '0.0.0.0:3000' },
      };
      const templateSrvMock = {
        replace: jest.fn((a: string) => a?.replace('$var', '"0.0.0.0:3000"')),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const replacedQuery = ds.applyTemplateVariables({ expr: 'foo: $var', refId: 'A' }, scopedVars);
      expect(replacedQuery.expr).toBe('foo: "0.0.0.0:3000"');
    });

    it('should correctly substitute an array of URLs into an OR expression', () => {
      const scopedVars = {
        var: {
          text: 'http://localhost:3001/,http://192.168.50.60:3000/foo',
          value: ['http://localhost:3001/', 'http://192.168.50.60:3000/foo']
        },
      };
      const templateSrvMock = {
        replace: jest.fn((a: string) => a?.replace('$var', '("http://localhost:3001/" OR "http://192.168.50.60:3000/foo")')),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const replacedQuery = ds.applyTemplateVariables({ expr: 'foo: $var', refId: 'A' }, scopedVars);
      expect(replacedQuery.expr).toBe('foo: ("http://localhost:3001/" OR "http://192.168.50.60:3000/foo")');
    });

    it('should replace $var with an empty string if the variable is empty', () => {
      const scopedVars = {
        var: { text: '', value: '' },
      };
      const templateSrvMock = {
        replace: jest.fn((a: string) => a?.replace('$var', '')),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const replacedQuery = ds.applyTemplateVariables({ expr: 'foo: $var', refId: 'A' }, scopedVars);
      expect(replacedQuery.expr).toBe('foo: ');
    });

    it('should correctly substitute multiple variables within a single expression', () => {
      const scopedVars = {
        var1: { text: 'foo', value: 'foo' },
        var2: { text: 'bar', value: 'bar' },
      };
      const templateSrvMock = {
        replace: jest.fn((a: string) => a?.replace('$var1', '"foo"').replace('$var2', '"bar"')),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const replacedQuery = ds.applyTemplateVariables({ expr: 'baz: $var1 AND qux: $var2', refId: 'A' }, scopedVars);
      expect(replacedQuery.expr).toBe('baz: "foo" AND qux: "bar"');
    });

    it('should apply ad-hoc filters to root query when adHocFiltersMode is rootQuery', () => {
      const adhocFilters: AdHocVariableFilter[] = [
        { key: 'level', operator: '=', value: 'error' },
      ];
      const templateSrvMock = {
        replace: jest.fn((a: string) => a),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const replacedQuery = ds.applyTemplateVariables(
        { expr: '_time:5m', refId: 'A', adHocFiltersMode: AdHocFiltersMode.RootQuery },
        {},
        adhocFilters
      );
      expect(replacedQuery.expr).toBe('level:="error" | _time:5m');
      expect(replacedQuery.extraFilters).toBeUndefined();
    });

    it('should apply ad-hoc filters as extra_filters when adHocFiltersMode is extraFilters', () => {
      const adhocFilters: AdHocVariableFilter[] = [
        { key: 'level', operator: '=', value: 'error' },
      ];
      const templateSrvMock = {
        replace: jest.fn((a: string) => a),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const replacedQuery = ds.applyTemplateVariables(
        { expr: '_time:5m', refId: 'A', adHocFiltersMode: AdHocFiltersMode.ExtraFilters },
        {},
        adhocFilters
      );
      expect(replacedQuery.expr).toBe('_time:5m');
      expect(replacedQuery.extraFilters).toBe('level:="error"');
    });

    it('should not apply ad-hoc filters when adHocFiltersMode is off', () => {
      const adhocFilters: AdHocVariableFilter[] = [
        { key: 'level', operator: '=', value: 'error' },
      ];
      const templateSrvMock = {
        replace: jest.fn((a: string) => a),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const replacedQuery = ds.applyTemplateVariables(
        { expr: '_time:5m', refId: 'A', adHocFiltersMode: AdHocFiltersMode.Off },
        {},
        adhocFilters
      );
      expect(replacedQuery.expr).toBe('_time:5m');
      expect(replacedQuery.extraFilters).toBeUndefined();
    });

    it('should apply multiple ad-hoc filters to root query when adHocFiltersMode is rootQuery', () => {
      const adhocFilters: AdHocVariableFilter[] = [
        { key: 'level', operator: '=', value: 'error' },
        { key: 'app', operator: '!=', value: 'test' },
      ];
      const templateSrvMock = {
        replace: jest.fn((a: string) => a),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const replacedQuery = ds.applyTemplateVariables(
        { expr: '_time:5m', refId: 'A', adHocFiltersMode: AdHocFiltersMode.RootQuery },
        {},
        adhocFilters
      );
      expect(replacedQuery.expr).toBe('level:="error" AND app:!="test" | _time:5m');
      expect(replacedQuery.extraFilters).toBeUndefined();
    });

    it('should handle rootQuery mode when no ad-hoc filters are present', () => {
      const templateSrvMock = {
        replace: jest.fn((a: string) => a),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const replacedQuery = ds.applyTemplateVariables(
        { expr: '_time:5m', refId: 'A', adHocFiltersMode: AdHocFiltersMode.RootQuery },
        {}
      );
      expect(replacedQuery.expr).toBe('_time:5m');
      expect(replacedQuery.extraFilters).toBeUndefined();
    });

    it('should preserve existing adHocFilters and apply them to root query in rootQuery mode', () => {
      const adhocFilters: AdHocVariableFilter[] = [
        { key: 'level', operator: '=', value: 'error' },
      ];
      const templateSrvMock = {
        replace: jest.fn((a: string) => a),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const replacedQuery = ds.applyTemplateVariables(
        {
          expr: '_time:5m',
          refId: 'A',
          adHocFilters: [{ key: 'app', operator: '=', value: 'frontend' }],
          adHocFiltersMode: AdHocFiltersMode.RootQuery,
        },
        {},
        adhocFilters
      );
      expect(replacedQuery.expr).toBe('app:="frontend" AND level:="error" | _time:5m');
      expect(replacedQuery.extraFilters).toBeUndefined();
    });

    it('should fall back to legacy isApplyExtraFiltersToRootQuery when adHocFiltersMode is not set', () => {
      const adhocFilters: AdHocVariableFilter[] = [
        { key: 'level', operator: '=', value: 'error' },
      ];
      const templateSrvMock = {
        replace: jest.fn((a: string) => a),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const replacedQuery = ds.applyTemplateVariables(
        { expr: '_time:5m', refId: 'A', isApplyExtraFiltersToRootQuery: true },
        {},
        adhocFilters
      );
      expect(replacedQuery.expr).toBe('level:="error" | _time:5m');
      expect(replacedQuery.extraFilters).toBeUndefined();
    });

    it('should not apply ad-hoc filters to root query when isApplyExtraFiltersToRootQuery is false', () => {
      const adhocFilters: AdHocVariableFilter[] = [
        { key: 'level', operator: '=', value: 'error' },
      ];
      const templateSrvMock = {
        replace: jest.fn((a: string) => a),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const replacedQuery = ds.applyTemplateVariables(
        { expr: '_time:5m', refId: 'A', isApplyExtraFiltersToRootQuery: false },
        {},
        adhocFilters
      );
      expect(replacedQuery.expr).toBe('_time:5m');
      expect(replacedQuery.extraFilters).toBe('level:="error"');
    });

    it('should apply multiple ad-hoc filters to root query when isApplyExtraFiltersToRootQuery is true', () => {
      const adhocFilters: AdHocVariableFilter[] = [
        { key: 'level', operator: '=', value: 'error' },
        { key: 'app', operator: '!=', value: 'test' },
      ];
      const templateSrvMock = {
        replace: jest.fn((a: string) => a),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const replacedQuery = ds.applyTemplateVariables(
        { expr: '_time:5m', refId: 'A', isApplyExtraFiltersToRootQuery: true },
        {},
        adhocFilters
      );
      expect(replacedQuery.expr).toBe('level:="error" AND app:!="test" | _time:5m');
      expect(replacedQuery.extraFilters).toBeUndefined();
    });

    it('should handle isApplyExtraFiltersToRootQuery when no ad-hoc filters are present', () => {
      const templateSrvMock = {
        replace: jest.fn((a: string) => a),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const replacedQuery = ds.applyTemplateVariables(
        { expr: '_time:5m', refId: 'A', isApplyExtraFiltersToRootQuery: true },
        {}
      );
      expect(replacedQuery.expr).toBe('_time:5m');
      expect(replacedQuery.extraFilters).toBeUndefined();
    });

    it('should preserve existing adHocFilters and apply them to root query when isApplyExtraFiltersToRootQuery is true', () => {
      const adhocFilters: AdHocVariableFilter[] = [
        { key: 'level', operator: '=', value: 'error' },
      ];
      const templateSrvMock = {
        replace: jest.fn((a: string) => a),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const replacedQuery = ds.applyTemplateVariables(
        {
          expr: '_time:5m',
          refId: 'A',
          adHocFilters: [{ key: 'app', operator: '=', value: 'frontend' }],
          isApplyExtraFiltersToRootQuery: true,
        },
        {},
        adhocFilters
      );
      expect(replacedQuery.expr).toBe('app:="frontend" AND level:="error" | _time:5m');
      expect(replacedQuery.extraFilters).toBeUndefined();
    });

    it('expands a marked level chip into extra_filters in extraFilters mode', () => {
      const templateSrvMock = {
        replace: jest.fn((a: string) => a),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const adHocFilters: AdHocFilter[] = [
        { key: 'level', operator: '=', value: 'error', fromLevelFilter: true },
      ];
      const replacedQuery = ds.applyTemplateVariables(
        { expr: '_time:5m', refId: 'A', adHocFiltersMode: AdHocFiltersMode.ExtraFilters, adHocFilters },
        {},
      );
      expect(replacedQuery.expr).toBe('_time:5m');
      expect(replacedQuery.extraFilters).toBe(`(${buildExactLevelExprMap([])['error']})`);
    });

    it('expands a marked level chip into the root query in rootQuery mode', () => {
      const templateSrvMock = {
        replace: jest.fn((a: string) => a),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const adHocFilters: AdHocFilter[] = [
        { key: 'level', operator: '=', value: 'error', fromLevelFilter: true },
      ];
      const replacedQuery = ds.applyTemplateVariables(
        { expr: '_time:5m', refId: 'A', adHocFiltersMode: AdHocFiltersMode.RootQuery, adHocFilters },
        {},
      );
      expect(replacedQuery.expr).toBe(`(${buildExactLevelExprMap([])['error']}) | _time:5m`);
      expect(replacedQuery.extraFilters).toBeUndefined();
    });

    it('keeps a marked level chip in extra_filters in off mode', () => {
      const templateSrvMock = {
        replace: jest.fn((a: string) => a),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const adHocFilters: AdHocFilter[] = [
        { key: 'level', operator: '=', value: 'error', fromLevelFilter: true },
      ];
      const replacedQuery = ds.applyTemplateVariables(
        { expr: '_time:5m', refId: 'A', adHocFiltersMode: AdHocFiltersMode.Off, adHocFilters },
        {},
      );
      expect(replacedQuery.expr).toBe('_time:5m');
      expect(replacedQuery.extraFilters).toBe(`(${buildExactLevelExprMap([])['error']})`);
    });

    it('OR-combines two marked level chips into one parenthesised group', () => {
      const templateSrvMock = {
        replace: jest.fn((a: string) => a),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const adHocFilters: AdHocFilter[] = [
        { key: 'level', operator: '=', value: 'error', fromLevelFilter: true },
        { key: 'level', operator: '=', value: 'warning', fromLevelFilter: true },
      ];
      const replacedQuery = ds.applyTemplateVariables(
        { expr: '_time:5m', refId: 'A', adHocFiltersMode: AdHocFiltersMode.ExtraFilters, adHocFilters },
        {},
      );
      const map = buildExactLevelExprMap([]);
      expect(replacedQuery.extraFilters).toBe(`(${map['error']} OR ${map['warning']})`);
    });

    it('expands a marked unknown-level chip into a negation', () => {
      const templateSrvMock = {
        replace: jest.fn((a: string) => a),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const adHocFilters: AdHocFilter[] = [
        { key: 'level', operator: '=', value: LogLevel.unknown, fromLevelFilter: true },
      ];
      const replacedQuery = ds.applyTemplateVariables(
        { expr: '_time:5m', refId: 'A', adHocFiltersMode: AdHocFiltersMode.ExtraFilters, adHocFilters },
        {},
      );
      // unknown = exact per-level expression (guard against earlier-level aliases, plus the
      // no-rule-matched negation), wrapped by expandLevelChips in parens.
      expect(replacedQuery.extraFilters).toBe(`(${buildExactLevelExprMap([])['unknown']})`);
    });

  });

  describe('getExtraFilters', () => {
    it('should return undefined when no adhoc filters are provided', () => {
      const result = ds.getExtraFilters();
      expect(result).toBeUndefined();
    });

    it('should return a valid query string when adhoc filters are present', () => {
      const filters: AdHocVariableFilter[] = [
        { key: 'key1', operator: '=', value: 'value1' },
        { key: 'key2', operator: '!=', value: 'value2' },
      ];
      const result = ds.getExtraFilters(filters);
      expect(result).toBe('key1:="value1" AND key2:!="value2"');
    });
  });

  describe('interpolateVariablesInQueries', () => {
    const dashboardFilters: AdHocVariableFilter[] = [
      { key: 'level', operator: '=', value: 'error' },
    ];

    it('interpolates placeholder values inside templateBuilder', () => {
      replaceMock.mockImplementation((s: string) => s?.replace(/\$app/g, 'smokestream'));
      const result = ds.interpolateVariablesInQueries(
        [
          {
            expr: 'app:"$app"',
            refId: 'A',
            templateBuilder: {
              pipes: [
                {
                  id: 'p1',
                  templateType: 'phrase',
                  segments: [
                    { type: 'text', value: 'app:' },
                    {
                      type: 'placeholder',
                      id: 'v1',
                      role: 'fieldValue',
                      value: '$app',
                      displayHint: 'value',
                      optionSource: 'freeText',
                    },
                  ],
                  tabOrder: ['v1'],
                },
              ],
            },
          },
        ],
        {}
      );
      expect(result[0].expr).toBe('app:"smokestream"');
      const segment = result[0].templateBuilder?.pipes[0].segments[1];
      expect(segment && 'value' in segment ? segment.value : undefined).toBe('smokestream');
    });

    it('interpolates streamFilters values', () => {
      replaceMock.mockImplementation((s: string) => s?.replace(/\$app/g, 'smokestream'));
      const result = ds.interpolateVariablesInQueries(
        [
          {
            expr: '*',
            refId: 'A',
            streamFilters: [{ label: 'app', operator: 'in', values: ['$app', 'static'] }],
          },
        ],
        {}
      );
      expect(result[0].streamFilters).toEqual([{ label: 'app', operator: 'in', values: ['smokestream', 'static'] }]);
    });

    it('expands a multi-value variable in streamFilters into separate values', () => {
      // Emulate the real templateSrv.replace: a multi-value variable hands the
      // array of selected values to the provided format function
      replaceMock.mockImplementation(
        (s: string, _vars: unknown, format?: (value: unknown, variable: unknown) => string) =>
          s?.replace(/\$app/g, () => (typeof format === 'function' ? format(['api', 'worker'], { name: 'app' }) : 'api'))
      );
      const result = ds.interpolateVariablesInQueries(
        [
          {
            expr: '*',
            refId: 'A',
            streamFilters: [{ label: 'app', operator: 'in', values: ['$app', 'static'] }],
          },
        ],
        {}
      );
      expect(result[0].streamFilters).toEqual([
        { label: 'app', operator: 'in', values: ['api', 'worker', 'static'] },
      ]);
    });

    it('deduplicates stream filter values after variable expansion', () => {
      replaceMock.mockImplementation(
        (s: string, _vars: unknown, format?: (value: unknown, variable: unknown) => string) =>
          s?.replace(/\$app/g, () => (typeof format === 'function' ? format(['api', 'worker'], { name: 'app' }) : 'api'))
      );
      const result = ds.interpolateVariablesInQueries(
        [
          {
            expr: '*',
            refId: 'A',
            streamFilters: [{ label: 'app', operator: 'in', values: ['$app', 'api'] }],
          },
        ],
        {}
      );
      expect(result[0].streamFilters).toEqual([{ label: 'app', operator: 'in', values: ['api', 'worker'] }]);
    });

    it('leaves queries without builder or stream filters untouched by the new interpolation', () => {
      const result = ds.interpolateVariablesInQueries([{ expr: '_time:5m', refId: 'A' }], {});
      expect(result[0].templateBuilder).toBeUndefined();
      expect(result[0].streamFilters).toBeUndefined();
    });

    it('materialises dashboard ad-hoc filters as chips when mode is extraFilters', () => {
      const result = ds.interpolateVariablesInQueries(
        [{ expr: '_time:5m', refId: 'A', adHocFiltersMode: AdHocFiltersMode.ExtraFilters }],
        {},
        dashboardFilters
      );
      expect(result[0].adHocFilters).toEqual(dashboardFilters);
      expect(result[0].expr).toBe('_time:5m');
      expect(result[0].extraFilters).toBeUndefined();
    });

    it('materialises dashboard ad-hoc filters as chips when no mode is set (defaults to extraFilters)', () => {
      const result = ds.interpolateVariablesInQueries(
        [{ expr: '_time:5m', refId: 'A' }],
        {},
        dashboardFilters
      );
      expect(result[0].adHocFilters).toEqual(dashboardFilters);
      expect(result[0].extraFilters).toBeUndefined();
    });

    it('inlines dashboard ad-hoc filters into expr when mode is rootQuery', () => {
      const result = ds.interpolateVariablesInQueries(
        [{ expr: '_time:5m', refId: 'A', adHocFiltersMode: AdHocFiltersMode.RootQuery }],
        {},
        dashboardFilters
      );
      expect(result[0].expr).toBe('level:="error" | _time:5m');
      expect(result[0].adHocFilters).toBeUndefined();
      expect(result[0].extraFilters).toBeUndefined();
    });

    it('combines panel chips with dashboard ad-hoc filters into expr in rootQuery mode', () => {
      const panelChips: AdHocFilter[] = [{ key: 'app', operator: '=', value: 'frontend' }];
      const result = ds.interpolateVariablesInQueries(
        [{
          expr: '_time:5m',
          refId: 'A',
          adHocFiltersMode: AdHocFiltersMode.RootQuery,
          adHocFilters: panelChips,
        }],
        {},
        dashboardFilters
      );
      expect(result[0].expr).toBe('app:="frontend" AND level:="error" | _time:5m');
      expect(result[0].adHocFilters).toBeUndefined();
    });

    it('clears the rootQuery mode once its filters are inlined into expr', () => {
      const result = ds.interpolateVariablesInQueries(
        [{ expr: '_time:5m', refId: 'A', adHocFiltersMode: AdHocFiltersMode.RootQuery }],
        {},
        dashboardFilters
      );
      expect(result[0].adHocFiltersMode).toBeUndefined();
      expect(result[0].isApplyExtraFiltersToRootQuery).toBeUndefined();
    });

    it('keeps the off mode', () => {
      const result = ds.interpolateVariablesInQueries(
        [{ expr: '_time:5m', refId: 'A', adHocFiltersMode: AdHocFiltersMode.Off }],
        {},
        dashboardFilters
      );
      expect(result[0].adHocFiltersMode).toBe(AdHocFiltersMode.Off);
    });

    it('drops dashboard ad-hoc filters when mode is off', () => {
      const result = ds.interpolateVariablesInQueries(
        [{ expr: '_time:5m', refId: 'A', adHocFiltersMode: AdHocFiltersMode.Off }],
        {},
        dashboardFilters
      );
      expect(result[0].adHocFilters).toBeUndefined();
    });

    it('preserves panel-level adHocFilters even in off mode', () => {
      const panelChips: AdHocFilter[] = [{ key: 'app', operator: '=', value: 'frontend' }];
      const result = ds.interpolateVariablesInQueries(
        [{
          expr: '_time:5m',
          refId: 'A',
          adHocFiltersMode: AdHocFiltersMode.Off,
          adHocFilters: panelChips,
        }],
        {},
        dashboardFilters
      );
      expect(result[0].adHocFilters).toEqual(panelChips);
    });

    it('honours legacy isApplyExtraFiltersToRootQuery flag (inlines into expr)', () => {
      const result = ds.interpolateVariablesInQueries(
        [{ expr: '_time:5m', refId: 'A', isApplyExtraFiltersToRootQuery: true }],
        {},
        dashboardFilters
      );
      expect(result[0].expr).toBe('level:="error" | _time:5m');
      expect(result[0].adHocFilters).toBeUndefined();
    });

    it('merges existing panel chips with dashboard ad-hoc filters', () => {
      const panelChips: AdHocFilter[] = [{ key: 'app', operator: '=', value: 'frontend' }];
      const result = ds.interpolateVariablesInQueries(
        [{ expr: '_time:5m', refId: 'A', adHocFilters: panelChips }],
        {},
        dashboardFilters
      );
      expect(result[0].adHocFilters).toEqual([...panelChips, ...dashboardFilters]);
    });

    it('leaves adHocFilters undefined when there are no chips to materialise', () => {
      const result = ds.interpolateVariablesInQueries(
        [{ expr: '_time:5m', refId: 'A' }],
        {},
        []
      );
      expect(result[0].adHocFilters).toBeUndefined();
    });

    it('returns input unchanged when queries is empty', () => {
      expect(ds.interpolateVariablesInQueries([], {}, dashboardFilters)).toEqual([]);
    });

    it('preserves the fromLevelFilter marker on returned adHocFilters (Explore round-trip)', () => {
      const templateSrvMock = {
        replace: jest.fn((a: string) => a),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const adHocFilters: AdHocFilter[] = [
        { key: 'level', operator: '=', value: 'error', fromLevelFilter: true },
      ];
      const [out] = ds.interpolateVariablesInQueries(
        [{ expr: '_time:5m', refId: 'A', adHocFiltersMode: AdHocFiltersMode.ExtraFilters, adHocFilters }],
        {},
      );
      expect(out.adHocFilters).toEqual([
        { key: 'level', operator: '=', value: 'error', fromLevelFilter: true },
      ]);
    });
  });

  describe('interpolateString', () => {
    it('should interpolate string with all and multi values', () => {
      const scopedVars = {};
      const variables = [
        {
          name: 'var1',
          current: [{ value: 'foo' }, { value: 'bar' }],
          multi: true,
          type: 'query',
          query: {
            type: 'fieldValue'
          }
        }, {
          name: 'var2',
          current: { value: VARIABLE_ALL_VALUE },
          multi: false,
        }
      ];
      const templateSrvMock = {
        replace: jest.fn(() => 'foo: in($_StartMultiVariable_foo_separator_bar_EndMultiVariable) bar: in(*)'),
        getVariables: jest.fn().mockReturnValue(variables),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const result = ds.interpolateString('foo: $var1 bar: $var2', scopedVars);
      expect(result).toStrictEqual('foo: in(\"foo\",\"bar\") bar:in(*)');
    });

    it('does not wrap wildcard `*` of a textbox variable in double quotes inside in(...) (regression)', () => {
      const variables = [
        {
          name: 'tenant',
          current: { value: ['0'] },
          multi: true,
          type: 'query',
          query: {
            type: 'fieldValue'
          }
        },
        {
          name: 'query_hash',
          current: { value: TEXT_FILTER_ALL_VALUE },
          type: 'textbox',
          multi: false,
        }
      ];
      const templateSrvMock = {
        replace: jest.fn(() =>
          'tenant:in($_StartMultiVariable_0_EndMultiVariable) | query_hash:in($_StartMultiVariable_*_EndMultiVariable) | type:="range" | count()'
        ),
        getVariables: jest.fn().mockReturnValue(variables),
      } as unknown as TemplateSrv;
      const ds = createDatasource(templateSrvMock);
      const result = ds.interpolateString(
        'tenant:in($tenant) | query_hash:$query_hash | type:="range" | count()',
        {},
      );
      expect(result).toBe('tenant:in("0") | query_hash:in(*) | type:="range" | count()');
    });
  });

  describe('max lines clamp', () => {
    describe('constructor', () => {
      it('clamps datasource maxLines to HARD_CAP when config value exceeds it', () => {
        const clamped = createDatasource(templateSrvStub, {
          jsonData: { maxLines: '50000' },
        });
        expect(clamped.maxLines).toBe(LOGS_LIMIT_HARD_CAP);
      });

      it('keeps datasource maxLines as configured when below HARD_CAP', () => {
        const ok = createDatasource(templateSrvStub, {
          jsonData: { maxLines: '500' },
        });
        expect(ok.maxLines).toBe(500);
      });

      it('falls back to default when maxLines is missing', () => {
        const def = createDatasource(templateSrvStub, { jsonData: {} });
        expect(def.maxLines).toBe(LOGS_LIMIT_DEFAULT);
      });
    });

    describe('query builder', () => {
      const buildRequest = (maxLines: number | undefined): DataQueryRequest<Query> => ({
        app: 'dashboard',
        requestId: 'r1',
        interval: '1s',
        intervalMs: 1000,
        range: {
          from: { utcOffset: () => 0 } as any,
          to: { utcOffset: () => 0 } as any,
          raw: { from: 'now-1h', to: 'now' },
        } as any,
        scopedVars: {},
        targets: [{ refId: 'A', expr: 'error', maxLines }],
        timezone: 'UTC',
        startTime: 0,
      }) as DataQueryRequest<Query>;

      it('clamps query.maxLines to HARD_CAP when it exceeds the cap', () => {
        const localDs = createDatasource(templateSrvStub, { jsonData: { maxLines: '500' } });
        const runQuerySpy = jest
          .spyOn(localDs, 'runQuery')
          .mockReturnValue({ subscribe: jest.fn() } as any);

        const req = buildRequest(50000);
        localDs.query(req);

        expect(runQuerySpy).toHaveBeenCalled();
        expect(req.targets[0].maxLines).toBe(LOGS_LIMIT_HARD_CAP);
        runQuerySpy.mockRestore();
      });

      it('keeps query.maxLines as-is when below HARD_CAP', () => {
        const localDs = createDatasource(templateSrvStub, { jsonData: { maxLines: '500' } });
        const runQuerySpy = jest
          .spyOn(localDs, 'runQuery')
          .mockReturnValue({ subscribe: jest.fn() } as any);

        const req = buildRequest(800);
        localDs.query(req);

        expect(req.targets[0].maxLines).toBe(800);
        runQuerySpy.mockRestore();
      });

      it('resolves the sort direction of a dashboard target and leaves its expression alone', () => {
        const localDs = createDatasource(templateSrvStub, { jsonData: { maxLines: '500' } });
        const runQuerySpy = jest
          .spyOn(localDs, 'runQuery')
          .mockReturnValue({ subscribe: jest.fn() } as any);

        const req = buildRequest(800);
        req.targets[0].queryType = QueryType.Instant;
        req.targets[0].direction = 'asc';
        localDs.query(req);

        expect(req.targets[0].direction).toBe('asc');
        expect(req.targets[0].expr).toBe('error');
        runQuerySpy.mockRestore();
      });

      // a direction saved with a dashboard panel travels with the query into Explore and drilldown
      it.each([
        ['drops it for a drilldown request', CoreApp.Unknown, undefined],
        ['replaces it with the Explore sort order', CoreApp.Explore, 'desc'],
      ])('does not let the saved direction leak: %s', (_name, app, expected) => {
        const localDs = createDatasource(templateSrvStub, { jsonData: { maxLines: '500' } });
        const runQuerySpy = jest
          .spyOn(localDs, 'runQuery')
          .mockReturnValue({ subscribe: jest.fn() } as any);

        const req = buildRequest(800);
        req.app = app;
        req.targets[0].queryType = QueryType.Instant;
        req.targets[0].direction = 'asc';
        localDs.query(req);

        expect(req.targets[0].direction).toBe(expected);
        runQuerySpy.mockRestore();
      });

      it('uses datasource.maxLines when query.maxLines is undefined', () => {
        const localDs = createDatasource(templateSrvStub, { jsonData: { maxLines: '2000' } });
        const runQuerySpy = jest
          .spyOn(localDs, 'runQuery')
          .mockReturnValue({ subscribe: jest.fn() } as any);

        const req = buildRequest(undefined);
        localDs.query(req);

        expect(req.targets[0].maxLines).toBe(2000);
        runQuerySpy.mockRestore();
      });
    });
  });

  describe('toggleQueryFilter', () => {
    const makeFilter = (
      type: FilterActionType,
      key = 'level',
      value = 'error',
    ): ToggleFilterAction => ({ type, options: { key, value } });

    it('adds FILTER_FOR into adHocFilters as an in-group chip when adHocFilters is empty', () => {
      const query: Query = { refId: 'A', expr: '_time:5m' };
      const result = ds.toggleQueryFilter(query, makeFilter(FilterActionType.FILTER_FOR));
      expect(result.adHocFilters).toEqual([{ key: 'level', operator: '=|', value: 'error', values: ['error'] }]);
      expect(result.expr).toBe('_time:5m');
    });

    it('adds FILTER_OUT as a not_in-group chip', () => {
      const query: Query = { refId: 'A', expr: '' };
      const result = ds.toggleQueryFilter(query, makeFilter(FilterActionType.FILTER_OUT));
      expect(result.adHocFilters).toEqual([{ key: 'level', operator: '!=|', value: 'error', values: ['error'] }]);
      expect(result.expr).toBe('*');
    });

    it('appends to existing adHocFilters of other keys', () => {
      const query: Query = {
        refId: 'A',
        expr: '*',
        adHocFilters: [{ key: 'app', operator: '=', value: 'api' }],
      };
      const result = ds.toggleQueryFilter(query, makeFilter(FilterActionType.FILTER_FOR));
      expect(result.adHocFilters).toEqual([
        { key: 'app', operator: '=', value: 'api' },
        { key: 'level', operator: '=|', value: 'error', values: ['error'] },
      ]);
      expect(result.expr).toBe('*');
    });

    it('merges a second value of the same key into one in-group chip', () => {
      const query: Query = {
        refId: 'A',
        expr: '*',
        adHocFilters: [{ key: 'level', operator: '=|', value: 'warn', values: ['warn'] }],
      };
      const result = ds.toggleQueryFilter(query, makeFilter(FilterActionType.FILTER_FOR));
      expect(result.adHocFilters).toEqual([
        { key: 'level', operator: '=|', value: 'warn', values: ['warn', 'error'] },
      ]);
    });

    it('toggles off existing FILTER_FOR (second click removes it)', () => {
      const query: Query = {
        refId: 'A',
        expr: '*',
        adHocFilters: [{ key: 'level', operator: '=', value: 'error' }],
      };
      const result = ds.toggleQueryFilter(query, makeFilter(FilterActionType.FILTER_FOR));
      expect(result.adHocFilters).toBeUndefined();
      expect(result.expr).toBe('*');
    });

    it('does not modify expr even when the same filter is already in expr', () => {
      const query: Query = { refId: 'A', expr: 'level:="error"' };
      const result = ds.toggleQueryFilter(query, makeFilter(FilterActionType.FILTER_FOR));
      expect(result.expr).toBe('level:="error"');
      expect(result.adHocFilters).toEqual([{ key: 'level', operator: '=|', value: 'error', values: ['error'] }]);
    });

    it('returns query unchanged when key or value is missing', () => {
      const query: Query = { refId: 'A', expr: '*' };
      const result = ds.toggleQueryFilter(query, {
        type: FilterActionType.FILTER_FOR,
        options: { key: '', value: '' },
      });
      expect(result).toEqual(query);
    });

    it('stores the raw value in adhoc chips and leaves escaping to serialization', () => {
      const query: Query = { refId: 'A', expr: '*' };
      const result = ds.toggleQueryFilter(query, {
        type: FilterActionType.FILTER_FOR,
        options: { key: 'app', value: 'a"b' },
      });
      expect(result.adHocFilters).toEqual([{ key: 'app', operator: '=|', value: 'a"b', values: ['a"b'] }]);
    });

    it('preserves keys with colons in adHocFilters as-is', () => {
      const query: Query = { refId: 'A', expr: '' };
      const result = ds.toggleQueryFilter(
        query,
        makeFilter(FilterActionType.FILTER_FOR, 'span:attr_id', '123'),
      );
      expect(result.adHocFilters).toEqual([
        { key: 'span:attr_id', operator: '=|', value: '123', values: ['123'] },
      ]);
    });

    const makeStreamsFrame = (streams: Array<Record<string, string> | null>): DataFrame =>
      ({
        fields: [{ name: 'streams', values: streams }],
        length: streams.length,
      }) as unknown as DataFrame;

    describe('stream fields routing', () => {
      it('routes FILTER_FOR on a stream field into streamFilters instead of adHocFilters', () => {
        const query: Query = { refId: 'A', expr: '*' };
        const frame = makeStreamsFrame([{ level: 'error', app: 'api' }]);
        const result = ds.toggleQueryFilter(query, { ...makeFilter(FilterActionType.FILTER_FOR), frame });
        expect(result.streamFilters).toEqual([{ label: 'level', operator: 'in', values: ['error'] }]);
        expect(result.adHocFilters).toBeUndefined();
      });

      it('routes FILTER_OUT on a stream field into a not_in group', () => {
        const query: Query = { refId: 'A', expr: '*' };
        const frame = makeStreamsFrame([{ level: 'error' }]);
        const result = ds.toggleQueryFilter(query, { ...makeFilter(FilterActionType.FILTER_OUT), frame });
        expect(result.streamFilters).toEqual([{ label: 'level', operator: 'not_in', values: ['error'] }]);
        expect(result.adHocFilters).toBeUndefined();
      });

      it('merges a second value of the same label into the in group', () => {
        const query: Query = {
          refId: 'A',
          expr: '*',
          streamFilters: [{ label: 'level', operator: 'in', values: ['warn'] }],
        };
        const frame = makeStreamsFrame([{ level: 'error' }]);
        const result = ds.toggleQueryFilter(query, { ...makeFilter(FilterActionType.FILTER_FOR), frame });
        expect(result.streamFilters).toEqual([{ label: 'level', operator: 'in', values: ['warn', 'error'] }]);
      });

      it('toggles the value off on the second FILTER_FOR click', () => {
        const query: Query = {
          refId: 'A',
          expr: '*',
          streamFilters: [{ label: 'level', operator: 'in', values: ['error'] }],
        };
        const frame = makeStreamsFrame([{ level: 'error' }]);
        const result = ds.toggleQueryFilter(query, { ...makeFilter(FilterActionType.FILTER_FOR), frame });
        expect(result.streamFilters).toBeUndefined();
      });

      it('stores the raw (unescaped) value in streamFilters', () => {
        const query: Query = { refId: 'A', expr: '*' };
        const frame = makeStreamsFrame([{ app: 'a"b' }]);
        const result = ds.toggleQueryFilter(query, {
          type: FilterActionType.FILTER_FOR,
          options: { key: 'app', value: 'a"b' },
          frame,
        });
        expect(result.streamFilters).toEqual([{ label: 'app', operator: 'in', values: ['a"b'] }]);
      });

      it('removes a matching exact chip when routing FILTER_OUT into streamFilters', () => {
        const query: Query = {
          refId: 'A',
          expr: '*',
          adHocFilters: [{ key: 'app', operator: '=', value: 'api' }],
        };
        const frame = makeStreamsFrame([{ app: 'api' }]);
        const result = ds.toggleQueryFilter(query, { ...makeFilter(FilterActionType.FILTER_OUT, 'app', 'api'), frame });
        expect(result.streamFilters).toEqual([{ label: 'app', operator: 'not_in', values: ['api'] }]);
        expect(result.adHocFilters).toBeUndefined();
      });

      it('removes only the matching value from a multi-value chip when routing into streamFilters', () => {
        const query: Query = {
          refId: 'A',
          expr: '*',
          adHocFilters: [{ key: 'app', operator: '=|', value: 'api', values: ['api', 'worker'] }],
        };
        const frame = makeStreamsFrame([{ app: 'api' }]);
        const result = ds.toggleQueryFilter(query, { ...makeFilter(FilterActionType.FILTER_FOR, 'app', 'api'), frame });
        expect(result.streamFilters).toEqual([{ label: 'app', operator: 'in', values: ['api'] }]);
        expect(result.adHocFilters).toEqual([{ key: 'app', operator: '=|', value: 'worker', values: ['worker'] }]);
      });

      it('removes a matching not-equals chip when routing FILTER_FOR into streamFilters', () => {
        const query: Query = {
          refId: 'A',
          expr: '*',
          adHocFilters: [{ key: 'app', operator: '!=', value: 'api' }],
        };
        const frame = makeStreamsFrame([{ app: 'api' }]);
        const result = ds.toggleQueryFilter(query, { ...makeFilter(FilterActionType.FILTER_FOR, 'app', 'api'), frame });
        expect(result.streamFilters).toEqual([{ label: 'app', operator: 'in', values: ['api'] }]);
        expect(result.adHocFilters).toBeUndefined();
      });

      it('keeps non-matching and non-exact chips when routing into streamFilters', () => {
        const query: Query = {
          refId: 'A',
          expr: '*',
          adHocFilters: [
            { key: 'app', operator: '=~', value: 'api.*' },
            { key: 'host', operator: '=', value: 'h1' },
          ],
        };
        const frame = makeStreamsFrame([{ app: 'api' }]);
        const result = ds.toggleQueryFilter(query, { ...makeFilter(FilterActionType.FILTER_FOR, 'app', 'api'), frame });
        expect(result.adHocFilters).toEqual(query.adHocFilters);
      });

      it('removes a chip whose raw value contains a quote when routing into streamFilters', () => {
        const query: Query = {
          refId: 'A',
          expr: '*',
          // chips store values raw; escaping happens only at serialization
          adHocFilters: [{ key: 'app', operator: '=', value: 'a"b' }],
        };
        const frame = makeStreamsFrame([{ app: 'a"b' }]);
        const result = ds.toggleQueryFilter(query, {
          type: FilterActionType.FILTER_OUT,
          options: { key: 'app', value: 'a"b' },
          frame,
        });
        expect(result.adHocFilters).toBeUndefined();
      });

      it('adds a regular adhoc chip when the key is not a stream field', () => {
        const query: Query = { refId: 'A', expr: '*' };
        const frame = makeStreamsFrame([{ app: 'api' }]);
        const result = ds.toggleQueryFilter(query, { ...makeFilter(FilterActionType.FILTER_FOR), frame });
        expect(result.adHocFilters).toEqual([{ key: 'level', operator: '=|', value: 'error', values: ['error'] }]);
        expect(result.streamFilters).toBeUndefined();
      });

      it('adds a regular adhoc chip when no frame is provided', () => {
        const query: Query = { refId: 'A', expr: '*' };
        const result = ds.toggleQueryFilter(query, makeFilter(FilterActionType.FILTER_OUT));
        expect(result.adHocFilters).toEqual([{ key: 'level', operator: '!=|', value: 'error', values: ['error'] }]);
      });
    });
  });

  describe('queryHasFilter', () => {
    it('finds a value in the adHocFilters chips', () => {
      const query: Query = {
        refId: 'A',
        expr: '*',
        adHocFilters: [{ key: 'level', operator: '=', value: 'error' }],
      };
      expect(ds.queryHasFilter(query, { key: 'level', value: 'error' })).toBe(true);
    });

    it('finds any value of a multi-value (one of) chip', () => {
      const query: Query = {
        refId: 'A',
        expr: '*',
        adHocFilters: [{ key: 'foo', operator: '=|', value: 'bar', values: ['bar', 'baz'] }],
      };
      expect(ds.queryHasFilter(query, { key: 'foo', value: 'baz' })).toBe(true);
      expect(ds.queryHasFilter(query, { key: 'foo', value: 'qux' })).toBe(false);
    });

    it('finds a raw value containing quotes in the chips', () => {
      const query: Query = {
        refId: 'A',
        expr: '*',
        adHocFilters: [{ key: 'app', operator: '=', value: 'a"b' }],
      };
      expect(ds.queryHasFilter(query, { key: 'app', value: 'a"b' })).toBe(true);
    });

    it('finds a value in the streamFilters in groups', () => {
      const query: Query = {
        refId: 'A',
        expr: '*',
        streamFilters: [{ label: 'app', operator: 'in', values: ['nginx'] }],
      };
      expect(ds.queryHasFilter(query, { key: 'app', value: 'nginx' })).toBe(true);
    });

    it('ignores not_in stream groups', () => {
      const query: Query = {
        refId: 'A',
        expr: '*',
        streamFilters: [{ label: 'app', operator: 'not_in', values: ['nginx'] }],
      };
      expect(ds.queryHasFilter(query, { key: 'app', value: 'nginx' })).toBe(false);
    });

    it('returns false when the value is in neither store', () => {
      const query: Query = { refId: 'A', expr: '*' };
      expect(ds.queryHasFilter(query, { key: 'app', value: 'nginx' })).toBe(false);
    });
  });
});

function settingsWithPreset(preset: OpenTelemetryPreset): Partial<DataSourceInstanceSettings<any>> {
  return {
    id: 1,
    uid: 'u',
    jsonData: {
      otelPreset: preset,
    },
  };
}

describe('VictoriaLogsDatasource preset merge', () => {
  it('does not add preset entries when otelPreset is absent', () => {
    const ds = createDatasource(templateSrvStub);
    expect(ds.derivedFields).toEqual([]);
    expect(ds.logLevelRules).toEqual([]);
  });

  it('does not add preset entries when enabled is false', () => {
    const ds = createDatasource(templateSrvStub, settingsWithPreset({
      enabled: false,
      detection: {
        traceIdField: 'trace_id',
      },
    }));
    expect(ds.derivedFields).toEqual([]);
    expect(ds.logLevelRules).toEqual([]);
  });

  it('does not add preset entries when detection snapshot is missing', () => {
    const ds = createDatasource(templateSrvStub, settingsWithPreset({
      enabled: true,
    }));
    expect(ds.derivedFields).toEqual([]);
    expect(ds.logLevelRules).toEqual([]);
  });

  it('merges preset derived fields when enabled with detection', () => {
    const ds = createDatasource(templateSrvStub, settingsWithPreset({
      enabled: true,
      tracesDatasourceUid: 'tempo-uid',
      detection: {
        traceIdField: 'trace_id',
      },
    }));
    expect(ds.derivedFields.map(f => f.name)).toEqual(['trace_id']);
    expect(ds.derivedFields.every(f => f.datasourceUid === 'tempo-uid')).toBe(true);
  });

  it('user derivedField with same name overrides preset entry', () => {
    const userField = {
      name: 'trace_id',
      matcherRegex: 'user-regex',
      matcherType: 'regex' as const,
      datasourceUid: 'user-uid',
      url: '',
    };
    const ds = createDatasource(templateSrvStub, {
      id: 1,
      uid: 'u',
      jsonData: {
        derivedFields: [userField],
        otelPreset: {
          enabled: true,
          tracesDatasourceUid: 'tempo-uid',
          detection: {
            traceIdField: 'trace_id',
          },
        },
      },
    });
    const traceFields = ds.derivedFields.filter(f => f.name === 'trace_id');
    expect(traceFields).toHaveLength(1);
    expect(traceFields[0].matcherRegex).toBe('user-regex');
  });

  it('merges preset log level rules when severity detection is present', () => {
    const ds = createDatasource(templateSrvStub, settingsWithPreset({
      enabled: true,
      detection: {
        traceIdField: 'trace_id',
        severity: {
          field: 'severity_text',
          valueCase: 'string',
          source: 'auto',
        },
      },
    }));
    // one rule per LogLevel alias — Grafana 13 added `emergency` and `information`
    expect(ds.logLevelRules).toHaveLength(20);
    expect(ds.logLevelRules.every(r => r.field === 'severity_text')).toBe(true);
  });

  it('user rule with same field|operator|value overrides preset rule', () => {
    const userRule = {
      field: 'severity_text',
      operator: LogLevelRuleType.Equals,
      value: 'ERROR',
      level: LogLevel.critical,
      enabled: true,
    };
    const ds = createDatasource(templateSrvStub, {
      id: 1,
      uid: 'u',
      jsonData: {
        logLevelRules: [userRule],
        otelPreset: {
          enabled: true,
          detection: {
            traceIdField: 'trace_id',
            severity: {
              field: 'severity_text',
              valueCase: 'string',
              source: 'auto',
            },
          },
        },
      },
    });
    // 20 preset alias rules (see above) + 1 user rule overriding one of them
    expect(ds.logLevelRules).toHaveLength(21);
    const errorRules = ds.logLevelRules.filter(r => r.value === 'ERROR');
    expect(errorRules).toHaveLength(1);
    expect(errorRules[0].level).toBe(LogLevel.critical);
  });

  describe('getSupplementaryQuery', () => {
    let ds: VictoriaLogsDatasource;

    beforeEach(() => {
      ds = createDatasource(templateSrvStub);
    });

    const makeRequest = (spanMs = HOUR_MS, timezone = 'UTC') => makeExploreRequest({ spanMs, timezone });

    const makeQuery = (queryType: QueryType, overrides: Partial<Query> = {}): Query => ({
      refId: 'A',
      expr: '*',
      queryType,
      ...overrides,
    });

    describe('LogsVolume', () => {
      const opts: SupplementaryQueryOptions = { type: SupplementaryQueryType.LogsVolume };

      it('returns a Hits supplementary query for Raw Logs (Instant) queryType', () => {
        const result = ds.getSupplementaryQuery(opts, makeQuery(QueryType.Instant), makeRequest());
        expect(result).toBeDefined();
        expect(result?.queryType).toBe(QueryType.Hits);
        expect(result?.supportingQueryType).toBe(SupportingQueryType.LogsVolume);
        expect(result?.refId).toBe('log-volume-A');
      });

      it.each([
        ['StatsRange (Range UI)', QueryType.StatsRange],
        ['Stats (Instant UI)', QueryType.Stats],
        ['Hits (internal)', QueryType.Hits],
      ])('returns undefined for %s — fix #630', (_label, queryType) => {
        const result = ds.getSupplementaryQuery(opts, makeQuery(queryType), makeRequest());
        expect(result).toBeUndefined();
      });

      it('returns undefined when the query is hidden', () => {
        const result = ds.getSupplementaryQuery(
          opts,
          makeQuery(QueryType.Instant, { hide: true }),
          makeRequest(),
        );
        expect(result).toBeUndefined();
      });

      it('buckets the volume by the VMUI step of the range (1h at the default 96 bars → 30s) with no grid shift in UTC', () => {
        const result = ds.getSupplementaryQuery(opts, makeQuery(QueryType.Instant), makeRequest());
        expect(result?.step).toBe('30s');
        expect(result?.timezoneOffset).toBeUndefined();
      });

      it('shifts week buckets to Monday in the local timezone (365d, UTC+2 → 7d, 3d2h)', () => {
        const request = makeRequest(365 * DAY_MS, 'Europe/Berlin');
        const result = ds.getSupplementaryQuery(opts, makeQuery(QueryType.Instant), request);
        expect(result?.step).toBe('7d');
        expect(result?.timezoneOffset).toBe('3d2h');
      });

      it('keeps the lightweight level grouping when no level rules are active', () => {
        const result = ds.getSupplementaryQuery(opts, makeQuery(QueryType.Instant), makeRequest());
        expect(result?.fields).toEqual(['level']);
        expect(result?.expr).toBe('*');
      });

      it('derives the level server-side via format pipes when level rules are active', () => {
        const dsWithRules = createDatasource(templateSrvStub, {
          id: 1,
          uid: 'u',
          jsonData: {
            logLevelRules: [
              { field: '_msg', operator: LogLevelRuleType.WordFilter, value: 'error', level: LogLevel.error, enabled: true },
            ],
          },
        });
        const result = dsWithRules.getSupplementaryQuery(opts, makeQuery(QueryType.Instant), makeRequest());
        expect(result?.fields).toEqual([DERIVED_LEVEL_FIELD]);
        expect(result?.expr).toContain(`* | format "" as ${DERIVED_LEVEL_FIELD}`);
        expect(result?.expr).toContain('_msg:"error"');
      });

      it('ignores disabled rules when deciding to add format pipes', () => {
        const dsDisabled = createDatasource(templateSrvStub, {
          id: 1,
          uid: 'u',
          jsonData: {
            logLevelRules: [
              { field: '_msg', operator: LogLevelRuleType.WordFilter, value: 'error', level: LogLevel.error, enabled: false },
            ],
          },
        });
        const result = dsDisabled.getSupplementaryQuery(opts, makeQuery(QueryType.Instant), makeRequest());
        expect(result?.fields).toEqual(['level']);
        expect(result?.expr).toBe('*');
      });

      it('inserts the format pipes before the trailing sort pipe', () => {
        const dsWithRules = createDatasource(templateSrvStub, {
          id: 1,
          uid: 'u',
          jsonData: {
            logLevelRules: [
              { field: '_msg', operator: LogLevelRuleType.WordFilter, value: 'error', level: LogLevel.error, enabled: true },
            ],
          },
        });
        const result = dsWithRules.getSupplementaryQuery(
          opts,
          makeQuery(QueryType.Instant, { expr: 'app:x | sort by (_time) desc' }),
          makeRequest(),
        );
        expect(result?.expr).toContain(`app:x | format "" as ${DERIVED_LEVEL_FIELD}`);
        expect(result?.expr?.endsWith(' | sort by (_time) desc')).toBe(true);
      });

      it('inserts the format pipes before the first sort-class pipe, keeping later pipes intact', () => {
        const dsWithRules = createDatasource(templateSrvStub, {
          id: 1,
          uid: 'u',
          jsonData: {
            logLevelRules: [
              { field: '_msg', operator: LogLevelRuleType.WordFilter, value: 'error', level: LogLevel.error, enabled: true },
            ],
          },
        });
        // hits ignores sort-class pipes and loses fields created after them — the format
        // pipes must land before `sort`, otherwise every bar collapses into `unknown`
        const result = dsWithRules.getSupplementaryQuery(
          opts,
          makeQuery(QueryType.Instant, { expr: '* | sort by (_time) desc | limit 10 | pack_json' }),
          makeRequest(),
        );
        expect(result?.expr).toContain(`* | format "" as ${DERIVED_LEVEL_FIELD}`);
        expect(result?.expr?.endsWith(' | sort by (_time) desc | limit 10 | pack_json')).toBe(true);
      });

      it('keeps the trailing sort pipe untouched when no level rules are active', () => {
        const result = ds.getSupplementaryQuery(
          opts,
          makeQuery(QueryType.Instant, { expr: 'app:x | sort by (_time) desc' }),
          makeRequest(),
        );
        expect(result?.expr).toBe('app:x | sort by (_time) desc');
      });

      it('does not append format pipes to an empty expression', () => {
        const dsWithRules = createDatasource(templateSrvStub, {
          id: 1,
          uid: 'u',
          jsonData: {
            logLevelRules: [
              { field: '_msg', operator: LogLevelRuleType.WordFilter, value: 'error', level: LogLevel.error, enabled: true },
            ],
          },
        });
        // A `| format ...` query without a filter part is unparsable; the empty-expr
        // target must stay empty so query() drops it, as it did before format pipes
        const result = dsWithRules.getSupplementaryQuery(
          opts,
          makeQuery(QueryType.Instant, { expr: '' }),
          makeRequest(),
        );
        expect(result?.expr).toBe('');
        expect(result?.fields).toEqual(['level']);
      });
    });

    describe('LogsSample', () => {
      const opts: SupplementaryQueryOptions = { type: SupplementaryQueryType.LogsSample };

      it.each([
        ['StatsRange (Range UI)', QueryType.StatsRange],
        ['Stats (Instant UI)', QueryType.Stats],
      ])('returns an Instant supplementary query for %s', (_label, queryType) => {
        const result = ds.getSupplementaryQuery(opts, makeQuery(queryType), makeRequest());
        expect(result).toBeDefined();
        expect(result?.queryType).toBe(QueryType.Instant);
        expect(result?.refId).toBe('log-sample-A');
      });

      it('carries no supporting-query marker: Grafana reuses the target in "Open logs in split view"', () => {
        const result = ds.getSupplementaryQuery(opts, makeQuery(QueryType.StatsRange), makeRequest());
        expect(result?.supportingQueryType).toBeUndefined();
      });

      it('drops the stats pipe so the sample returns the log lines behind the chart', () => {
        const result = ds.getSupplementaryQuery(
          opts,
          makeQuery(QueryType.StatsRange, { expr: '{app="a"} level:=error | unpack_json | stats by (loggerName) count() logs' }),
          makeRequest(),
        );
        expect(result?.expr).toBe('{app="a"} level:=error | unpack_json');
      });

      it.each([
        ['Instant (Raw Logs UI)', QueryType.Instant],
        ['Hits (internal)', QueryType.Hits],
      ])('returns undefined for %s — would duplicate the main request', (_label, queryType) => {
        const result = ds.getSupplementaryQuery(opts, makeQuery(queryType), makeRequest());
        expect(result).toBeUndefined();
      });
    });
  });

  describe('getTagKeys / getTagValues narrow-down', () => {
    let dsLocal: VictoriaLogsDatasource;
    let getFieldList: jest.Mock;

    beforeEach(() => {
      const templateSrvMock = {
        replace: jest.fn((a: string) => a),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      dsLocal = createDatasource(templateSrvMock);
      getFieldList = jest.fn().mockResolvedValue([{ value: 'foo' }]);
      dsLocal.languageProvider = { getFieldList } as any;
    });

    it('getTagKeys without filters sends no narrowing query', async () => {
      await dsLocal.getTagKeys({ filters: [] });
      expect(getFieldList.mock.calls[0][0].query).toBeUndefined();
    });

    it('getTagKeys with one filter builds LogsQL query', async () => {
      const filters: AdHocVariableFilter[] = [{ key: 'level', operator: '=', value: 'error' }];
      await dsLocal.getTagKeys({ filters });
      expect(getFieldList.mock.calls[0][0].query).toBe('level:="error"');
    });

    it('getTagKeys with two filters joins them with AND', async () => {
      const filters: AdHocVariableFilter[] = [
        { key: 'level', operator: '=', value: 'error' },
        { key: 'app', operator: '=', value: 'api' },
      ];
      await dsLocal.getTagKeys({ filters });
      expect(getFieldList.mock.calls[0][0].query).toBe('level:="error" AND app:="api"');
    });

    it('getTagValues excludes filters on the queried key', async () => {
      const filters: AdHocVariableFilter[] = [
        { key: 'level', operator: '=', value: 'error' },
        { key: 'app', operator: '=', value: 'api' },
      ];
      await dsLocal.getTagValues({ key: 'level', filters });
      const opts = getFieldList.mock.calls[0][0];
      expect(opts.field).toBe('level');
      expect(opts.query).toBe('app:="api"');
    });

    it('getTagValues narrows by other-key filters', async () => {
      const filters: AdHocVariableFilter[] = [{ key: 'level', operator: '=', value: 'error' }];
      await dsLocal.getTagValues({ key: 'app', filters });
      const opts = getFieldList.mock.calls[0][0];
      expect(opts.field).toBe('app');
      expect(opts.query).toBe('level:="error"');
    });

    it('getTagValues with only same-key filter sends no narrowing query', async () => {
      const filters: AdHocVariableFilter[] = [{ key: 'level', operator: '=', value: 'error' }];
      await dsLocal.getTagValues({ key: 'level', filters });
      expect(getFieldList.mock.calls[0][0].query).toBeUndefined();
    });

    it('getTagKeys resolves a variable in the filter value', async () => {
      const templateSrvMock = {
        replace: jest.fn(() => 'env:="prod"'),
        getVariables: jest.fn().mockReturnValue([]),
      } as unknown as TemplateSrv;
      const ds2 = createDatasource(templateSrvMock);
      const gfl = jest.fn().mockResolvedValue([]);
      ds2.languageProvider = { getFieldList: gfl } as any;
      const filters: AdHocVariableFilter[] = [{ key: 'env', operator: '=', value: '$env' }];
      await ds2.getTagKeys({ filters });
      expect(gfl.mock.calls[0][0].query).toBe('env:="prod"');
    });

    it('getTagKeys builds regex operator filter', async () => {
      const filters: AdHocVariableFilter[] = [{ key: 'app', operator: '=~', value: 'api.*' }];
      await dsLocal.getTagKeys({ filters });
      expect(getFieldList.mock.calls[0][0].query).toBe('app:~"api.*"');
    });
  });
});

describe('VictoriaLogsDatasource live streaming', () => {
  const buildStreamFrame = (): DataFrame => ({
    refId: 'A',
    length: 1,
    fields: [
      { name: 'Time', type: FieldType.time, config: {}, values: [0] },
      { name: 'Line', type: FieldType.string, config: {}, values: ['msg'] },
      { name: 'labels', type: FieldType.other, config: {}, values: [{ app: 'nginx' }] },
    ],
  });

  const makeLiveRequest = (query: Partial<Query>): DataQueryRequest<Query> => ({
    app: 'explore',
    requestId: 'r1',
    interval: '1s',
    intervalMs: 1000,
    liveStreaming: true,
    range: {
      from: { utcOffset: () => 0, diff: () => 3600 } as any,
      to: { utcOffset: () => 0, diff: () => 3600 } as any,
      raw: { from: 'now-1h', to: 'now' },
    } as any,
    scopedVars: {},
    targets: [{ refId: 'A', expr: '*', queryType: QueryType.Instant, ...query } as Query],
    timezone: 'UTC',
    startTime: 0,
  }) as DataQueryRequest<Query>;

  const getDataStream = jest.fn();

  const runLiveQuery = async (query: Partial<Query>): Promise<DataQueryResponse> => {
    getDataStream.mockReset().mockReturnValue(of({ data: [buildStreamFrame()] }));
    jest.spyOn(grafanaRuntime, 'getGrafanaLiveSrv').mockReturnValue({
      getDataStream,
    } as unknown as ReturnType<typeof grafanaRuntime.getGrafanaLiveSrv>);

    const ds = createDatasource(templateSrvStub);
    return firstValueFrom(ds.query(makeLiveRequest(query)));
  };

  const liveAddr = (callIndex = 0) => getDataStream.mock.calls[callIndex][0].addr;

  it('packs labels into the Line field when packJson is enabled', async () => {
    const response = await runLiveQuery({ packJson: true });

    const lineField = (response.data[0] as DataFrame).fields.find((f) => f.name === 'Line');
    expect(lineField?.values[0]).toBe('{"_msg":"msg","app":"nginx"}');
  });

  it('keeps the Line field untouched when packJson is disabled', async () => {
    const response = await runLiveQuery({});

    const lineField = (response.data[0] as DataFrame).fields.find((f) => f.name === 'Line');
    expect(lineField?.values[0]).toBe('msg');
  });

  it('sends the stream filters and the ad hoc filters of the query to the backend', async () => {
    await runLiveQuery({
      streamFilters: [{ label: 'app', operator: 'in', values: ['nginx'] }],
      adHocFilters: [{ key: 'level', operator: '=', value: 'error' }],
    });

    expect(liveAddr().data).toMatchObject({
      extraStreamFilters: '_stream:{app in ("nginx")}',
      extraFilters: 'level:="error"',
    });
  });

  it('opens a new live channel when the stream filters change', async () => {
    await runLiveQuery({ streamFilters: [{ label: 'app', operator: 'in', values: ['nginx'] }] });
    const firstPath = liveAddr().path;
    await runLiveQuery({ streamFilters: [{ label: 'app', operator: 'in', values: ['api'] }] });

    expect(liveAddr().path).not.toBe(firstPath);
  });
});

describe('getDataProvider', () => {
  const makeRequest = (targets: Query[]) => makeExploreRequest({ targets });
  const rawLogs: Query = { refId: 'A', expr: '*', queryType: QueryType.Instant };

  const volumeSpy = jest.mocked(queryLogsVolume);
  /** The hits source the provider handed to the volume pipeline */
  const providerSource = () => volumeSpy.mock.calls[0][1];
  const isHitsCall = ([req]: [DataQueryRequest<Query>]) => req.targets[0].queryType === QueryType.Hits;

  let backendQuery: jest.SpyInstance;
  beforeEach(() => {
    volumeSpy.mockReset().mockReturnValue(of({ data: [] }));
    backendQuery = jest.spyOn(grafanaRuntime.DataSourceWithBackend.prototype, 'query').mockReturnValue(of({ data: [] }));
    jest.spyOn(store, 'get').mockReturnValue('Descending');
  });
  afterEach(() => jest.restoreAllMocks());

  it('builds the volume request and runs the hits at once when no logs gate is pending', () => {
    const ds = createDatasource(templateSrvStub);
    ds.getDataProvider(SupplementaryQueryType.LogsVolume, makeRequest([rawLogs]));

    expect(volumeSpy).toHaveBeenCalledWith(expect.objectContaining({ targets: [expect.objectContaining({ refId: 'log-volume-A' })] }), expect.anything(), []);
    providerSource().subscribe();
    expect(backendQuery).toHaveBeenCalledTimes(1);
    expect(backendQuery.mock.calls[0][0].targets[0]).toMatchObject({ refId: 'log-volume-A', queryType: QueryType.Hits });
  });

  it('runs the logs sample of a stats query as a raw logs query without the stats pipe', () => {
    const ds = createDatasource(templateSrvStub);
    const stats: Query = { refId: 'A', expr: 'app:x | stats by (host) count() hits', queryType: QueryType.StatsRange };
    const provider = ds.getDataProvider(SupplementaryQueryType.LogsSample, makeRequest([stats]));

    expect(provider).toBeDefined();
    provider!.subscribe();
    expect(backendQuery).toHaveBeenCalledTimes(1);
    expect(backendQuery.mock.calls[0][0].targets[0]).toMatchObject({
      refId: 'log-sample-A',
      queryType: QueryType.Instant,
      supportingQueryType: SupportingQueryType.LogsSample,
      expr: 'app:x',
      direction: 'desc',
    });
  });

  it('returns no logs sample provider for a raw logs query', () => {
    const ds = createDatasource(templateSrvStub);
    expect(ds.getDataProvider(SupplementaryQueryType.LogsSample, makeRequest([rawLogs]))).toBeUndefined();
  });

  it('holds the hits back until the raw logs of the query() made right before have answered', () => {
    const ds = createDatasource(templateSrvStub);
    const scheduler = new TestScheduler((a, e) => expect(a).toEqual(e));
    scheduler.run(({ cold, flush }) => {
      backendQuery.mockImplementation((req: DataQueryRequest<Query>) =>
        cold<DataQueryResponse>(req.targets[0].queryType === QueryType.Hits ? '-(a|)' : '--(a|)', { a: { data: [] } })
      );
      const request = makeRequest([rawLogs]);
      ds.query(request).subscribe();
      ds.getDataProvider(SupplementaryQueryType.LogsVolume, { ...request, requestId: 'r1_logs_volume_0' });
      providerSource().subscribe();

      // at 1 ms only the logs request is in flight; the hits follow their answer at 2 ms
      cold('-x').subscribe(() => expect(backendQuery).toHaveBeenCalledTimes(1));
      flush();
      expect(backendQuery.mock.calls.map(isHitsCall)).toEqual([false, true]);
    });
  });

  it('skips the hits and completes the volume empty when the logs request fails', () => {
    const ds = createDatasource(templateSrvStub);
    backendQuery.mockImplementation((req: DataQueryRequest<Query>) =>
      req.targets[0].queryType === QueryType.Hits ? of({ data: [] }) : throwError(() => new Error('boom'))
    );
    const request = makeRequest([rawLogs]);
    const volume: DataQueryResponse[] = [];
    new TestScheduler((a, e) => expect(a).toEqual(e)).run(({ flush }) => {
      ds.query(request).subscribe({ error: () => undefined });
      ds.getDataProvider(SupplementaryQueryType.LogsVolume, request);
      providerSource().subscribe((p) => volume.push(p));
      flush();
    });
    expect(backendQuery.mock.calls.filter(isHitsCall)).toHaveLength(0);
    expect(volume).toEqual([{ data: [], state: LoadingState.Done }]);
  });

  it('keeps the logs query streaming until the volume is finished, so Explore keeps the Cancel button', () => {
    const ds = createDatasource(templateSrvStub);
    const scheduler = new TestScheduler((a, e) => expect(a).toEqual(e));
    scheduler.run(({ cold, expectObservable }) => {
      backendQuery.mockImplementation((req: DataQueryRequest<Query>) =>
        cold<DataQueryResponse>(req.targets[0].queryType === QueryType.Hits ? '--(a|)' : '-(a|)', { a: { data: [] } })
      );
      const request = makeRequest([rawLogs]);
      const logs = ds.query(request);
      ds.getDataProvider(SupplementaryQueryType.LogsVolume, request);
      expectObservable(providerSource()).toBe('---(a|)', { a: { data: [] } });
      // the leading empty packet clears the previous Explore result, then the logs are held in Streaming
      expectObservable(logs).toBe('ps-(d|)', {
        p: { data: [emptyLogsFrame('A')], state: LoadingState.Streaming },
        s: expect.objectContaining({ state: LoadingState.Streaming }),
        d: expect.objectContaining({ state: LoadingState.Done }),
      });
    });
  });

  it('hands the gate over once — the next provider without a query() runs the hits at once', () => {
    const ds = createDatasource(templateSrvStub);
    const request = makeRequest([rawLogs]);
    ds.query(request);
    ds.getDataProvider(SupplementaryQueryType.LogsVolume, request);
    volumeSpy.mockClear();
    ds.getDataProvider(SupplementaryQueryType.LogsVolume, request);
    providerSource().subscribe();
    // backendQuery also saw the logs request of query(), so count the hits only
    expect(backendQuery.mock.calls.filter(isHitsCall)).toHaveLength(1);
  });

  it('sends the bucket grid shift of the volume target to the backend instead of the plain timezone offset', () => {
    const ds = createDatasource(templateSrvStub);
    ds.getDataProvider(SupplementaryQueryType.LogsVolume, makeExploreRequest({ targets: [rawLogs], spanMs: 365 * DAY_MS, timezone: 'Europe/Berlin' }));
    providerSource().subscribe();
    // 365d → 7d buckets shifted to Monday: 3d on top of UTC+2
    expect(backendQuery.mock.calls[0][0].targets[0]).toMatchObject({ step: '7d', timezoneOffset: '3d2h' });
  });

  it.each([
    ['a dashboard request', { app: CoreApp.Dashboard }],
    ['a mixed request with a stats target', { targets: [rawLogs, { refId: 'B', expr: '* | stats count()', queryType: QueryType.StatsRange }] }],
  ])('runs the hits at once after %s — no gate is opened', (_label, overrides) => {
    const ds = createDatasource(templateSrvStub);
    const request = { ...makeRequest([rawLogs]), ...overrides } as DataQueryRequest<Query>;
    ds.query(request);
    ds.getDataProvider(SupplementaryQueryType.LogsVolume, request);
    providerSource().subscribe();
    expect(backendQuery.mock.calls.filter(isHitsCall)).toHaveLength(1);
  });
});

describe('getDataProvider with incremental hits loading', () => {
  const rawLogs: Query = { refId: 'A', expr: '*', queryType: QueryType.Instant };
  // 3 s at the default 96 target bars → 1 s step → three bars
  const makeRequest = (targets: Query[] = [rawLogs]) => makeExploreRequest({ targets, spanMs: 3000 });
  const isHits = (req: DataQueryRequest<Query>) => req.targets[0].queryType === QueryType.Hits;
  const isWholeRange = (req: DataQueryRequest<Query>, request: DataQueryRequest<Query>) =>
    req.range.from.valueOf() === request.range.from.valueOf() && req.range.to.valueOf() === request.range.to.valueOf();
  const budget = (req: DataQueryRequest<Query>) => req.targets[0].firstByteTimeoutMs;
  /** What the backend returns for a request given up at its first byte budget */
  const slow: DataQueryResponse = { data: [slowQueryFrame('A')] };

  const volumeSpy = jest.mocked(queryLogsVolume);
  const providerSource = () => volumeSpy.mock.calls[0][1];

  let backendQuery: jest.SpyInstance;
  let scheduler: TestScheduler;
  beforeEach(() => {
    volumeSpy.mockReset().mockReturnValue(of({ data: [] }));
    backendQuery = jest.spyOn(grafanaRuntime.DataSourceWithBackend.prototype, 'query');
    jest.spyOn(store, 'get').mockReturnValue('Descending');
    scheduler = new TestScheduler((a, e) => expect(a).toEqual(e));
  });
  afterEach(() => jest.restoreAllMocks());

  /** A backend whose whole-range hits never make the budget: the marker comes back when the budget is up */
  const slowHitsBackend = (cold: RunHelpers['cold'], request: DataQueryRequest<Query>) => (req: DataQueryRequest<Query>) =>
    isHits(req) && isWholeRange(req, request) ? cold<DataQueryResponse>(`${budget(req)}ms (m|)`, { m: slow }) : cold<DataQueryResponse>('-(a|)', { a: { data: [] } });

  it('registers the bar-by-bar job in the run registry of the datasource uid under the request of the pane', () => {
    const ds = createDatasource(templateSrvStub, { uid: 'ds-incremental' });
    const request = makeRequest();
    const seen: Array<IncrementalHitsLoadingJob | undefined> = [];
    getIncrementalHitsLoadingRuns('ds-incremental').job$(request.requestId).subscribe((job) => seen.push(job));
    scheduler.run(({ cold, flush }) => {
      backendQuery.mockImplementation(slowHitsBackend(cold, request));
      ds.query(request).subscribe();
      ds.getDataProvider(SupplementaryQueryType.LogsVolume, request);
      providerSource().subscribe();
      flush();
    });
    // none before the bars, the job while they load (one state per bar), none again once they are done
    const phases = seen.map((job) => (job ? 'job' : 'none')).filter((phase, i, all) => phase !== all[i - 1]);
    expect(phases).toEqual(['none', 'job', 'none']);
  });

  it('sends the one-shot hits with the 3 s budget and switches to bars when the backend gives them up', () => {
    const ds = createDatasource(templateSrvStub);
    const request = makeRequest();
    scheduler.run(({ cold, expectObservable }) => {
      backendQuery.mockImplementation(slowHitsBackend(cold, request));
      ds.query(request).subscribe();
      ds.getDataProvider(SupplementaryQueryType.LogsVolume, request);
      // logs at 1 ms, the one-shot hits are given up at 3001 ms, the bars answer at 3002, 3003 and 3004 ms
      expectObservable(providerSource()).toBe('3002ms ab(cd|)', {
        a: expect.objectContaining({ state: LoadingState.Streaming }),
        b: expect.objectContaining({ state: LoadingState.Streaming }),
        c: expect.objectContaining({ state: LoadingState.Streaming }),
        d: expect.objectContaining({ state: LoadingState.Done }),
      });
    });
    const hits = backendQuery.mock.calls.filter(([req]) => isHits(req)).map(([req]) => req);
    const to = request.range.to.valueOf();
    expect(hits.map((req) => [req.range.from.valueOf(), req.range.to.valueOf()])).toEqual([
      [to - 3000, to],
      [to - 1000, to],
      [to - 2000, to - 1000],
      [to - 3000, to - 2000],
    ]);
    expect(hits.map(budget)).toEqual([3000, undefined, undefined, undefined]);
  });

  it('sends the raw logs with the budget while the volume waits, loads the bars when the backend gives them up and ends the logs with the ones the bars collected', () => {
    const ds = createDatasource(templateSrvStub);
    const request = makeRequest();
    scheduler.run(({ cold, expectObservable }) => {
      backendQuery.mockImplementation((req: DataQueryRequest<Query>) =>
        !isHits(req) && budget(req) ? cold<DataQueryResponse>(`${budget(req)}ms (m|)`, { m: slow }) : cold<DataQueryResponse>('-(a|)', { a: { data: [] } })
      );
      const logs = ds.query(request);
      ds.getDataProvider(SupplementaryQueryType.LogsVolume, request);
      // the logs are given up at 3000 ms: bars at 3001, 3002, 3003 ms; no bar has hits, so the logs end empty with the volume
      expectObservable(providerSource()).toBe('3001ms ab(cd|)', {
        a: expect.objectContaining({ state: LoadingState.Streaming }),
        b: expect.objectContaining({ state: LoadingState.Streaming }),
        c: expect.objectContaining({ state: LoadingState.Streaming }),
        d: expect.objectContaining({ state: LoadingState.Done }),
      });
      expectObservable(logs).toBe('p 3002ms (d|)', {
        p: { data: [emptyLogsFrame('A')], state: LoadingState.Streaming },
        d: { data: [emptyLogsFrame('A')], state: LoadingState.Done },
      });
    });
    const calls = backendQuery.mock.calls.map(([req]) => req);
    expect(calls.map((req) => (isHits(req) ? 'hits' : 'logs'))).toEqual(['logs', 'hits', 'hits', 'hits']);
    expect(calls.filter((req) => !isHits(req)).map(budget)).toEqual([3000]);
    expect(calls.some((req) => isHits(req) && isWholeRange(req, request))).toBe(false);
  });

  it('requests every bar with the parameters of the whole-range hits request, whatever the offset at the bar itself', () => {
    const ds = createDatasource(templateSrvStub);
    // Europe/London: UTC+0 on 15 March, UTC+1 from 29 March; 30 days at 96 target bars → 6h buckets
    const timezone = 'Europe/London';
    const request = {
      ...makeExploreRequest({ targets: [rawLogs], timezone }),
      range: {
        from: dateTimeForTimeZone(timezone, Date.UTC(2026, 2, 15)),
        to: dateTimeForTimeZone(timezone, Date.UTC(2026, 3, 14)),
        raw: { from: 'now-30d', to: 'now' },
      },
    } as DataQueryRequest<Query>;
    scheduler.run(({ cold, flush }) => {
      backendQuery.mockImplementation(slowHitsBackend(cold, request));
      ds.query(request).subscribe();
      ds.getDataProvider(SupplementaryQueryType.LogsVolume, request);
      providerSource().subscribe();
      flush();
    });
    const [wholeRange, ...bars] = backendQuery.mock.calls.filter(([req]) => isHits(req)).map(([req]) => req.targets[0]);
    expect(wholeRange).toMatchObject({ step: '6h', timezoneOffset: undefined });
    expect(bars).toHaveLength(120);
    bars.forEach((bar) => expect(bar).toMatchObject({ step: '6h', timezoneOffset: undefined, expr: wholeRange.expr }));
  });

  it('keeps the plain one-shot hits without a budget when a target has the option switched off', () => {
    const ds = createDatasource(templateSrvStub);
    const request = makeRequest([{ ...rawLogs, incrementalHitsLoading: false }]);
    scheduler.run(({ cold, expectObservable }) => {
      backendQuery.mockImplementation((req: DataQueryRequest<Query>) => cold<DataQueryResponse>(isHits(req) ? '10s (a|)' : '-(a|)', { a: { data: [] } }));
      ds.query(request).subscribe();
      ds.getDataProvider(SupplementaryQueryType.LogsVolume, request);
      expectObservable(providerSource()).toBe('10001ms (a|)', { a: expect.objectContaining({ data: [] }) });
    });
    const calls = backendQuery.mock.calls.map(([req]) => req);
    expect(calls.filter(isHits)).toHaveLength(1);
    expect(calls.map(budget)).toEqual([undefined, undefined]);
  });
});
