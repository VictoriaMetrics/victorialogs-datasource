import React, { useCallback, useEffect, useState } from 'react';

import { AppPlugin, rangeUtil, TimeRange } from '@grafana/data';
import { DataSourcePicker, getDataSourceSrv, locationService, PluginPage } from '@grafana/runtime';

import DrilldownDrawer from '../src/components/QueryEditor/Drilldown/DrilldownDrawer';
import { PLUGIN_ID } from '../src/constants';
import { VictoriaLogsDatasource } from '../src/datasource';
import { Query, QueryEditorMode } from '../src/types';

const QUERY: Query = { refId: 'A', expr: '*', editorMode: QueryEditorMode.Code };
const noop = () => {};

const DrilldownPage = () => {
  const [datasource, setDatasource] = useState<VictoriaLogsDatasource>();
  const [range] = useState(() => rangeUtil.convertRawToRange({ from: 'now-15m', to: 'now' }));

  const selectDatasource = useCallback(async (uid: string) => {
    setDatasource((await getDataSourceSrv().get(uid)) as unknown as VictoriaLogsDatasource);
  }, []);

  useEffect(() => {
    const list = getDataSourceSrv().getList({ pluginId: PLUGIN_ID });
    const initial = list.find((ds) => ds.isDefault) ?? list[0];
    if (initial) {
      selectDatasource(initial.uid);
    }
  }, [selectDatasource]);

  const openInExplore = (query: Query, { raw }: TimeRange) => {
    const pane = { datasource: datasource?.uid, queries: [{ ...query, datasource: datasource?.getRef() }], range: raw };
    const panes = JSON.stringify({ drilldown: pane });
    locationService.push(`/explore?${new URLSearchParams({ schemaVersion: '1', panes })}`);
  };

  return (
    <PluginPage actions={<DataSourcePicker pluginId={PLUGIN_ID} current={datasource?.uid} noDefault onChange={(ds) => selectDatasource(ds.uid)} />}>
      {datasource && (
        <DrilldownDrawer
          key={datasource.uid}
          asPage
          datasource={datasource}
          query={QUERY}
          range={range}
          onChange={openInExplore}
          onRunQuery={noop}
          onClose={noop}
        />
      )}
    </PluginPage>
  );
};

export const plugin = new AppPlugin().setRootPage(DrilldownPage);
