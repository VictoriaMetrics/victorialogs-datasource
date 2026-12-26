import React, { useEffect, useState } from 'react';

import { AppPlugin, rangeUtil, TimeRange } from '@grafana/data';
import { DataSourcePicker, getDataSourceSrv, locationService, PluginPage } from '@grafana/runtime';

import DrilldownDrawer from '../src/components/QueryEditor/Drilldown/DrilldownDrawer';
import { PLUGIN_ID } from '../src/constants';
import { VictoriaLogsDatasource } from '../src/datasource';
import { Query, QueryEditorMode } from '../src/types';

const QUERY: Query = { refId: 'A', expr: '*', editorMode: QueryEditorMode.Code };
const noop = () => {};

const DrilldownPage = () => {
  const [uid, setUid] = useState(() => getDataSourceSrv().getList({ pluginId: PLUGIN_ID })[0]?.uid);
  const [datasource, setDatasource] = useState<VictoriaLogsDatasource>();
  const [range] = useState(() => rangeUtil.convertRawToRange({ from: 'now-15m', to: 'now' }));

  useEffect(() => {
    if (uid) {
      getDataSourceSrv()
        .get(uid)
        .then((ds) => setDatasource(ds as unknown as VictoriaLogsDatasource));
    }
  }, [uid]);

  const openInExplore = (query: Query, { raw }: TimeRange) => {
    const pane = { datasource: uid, queries: [{ ...query, datasource: { type: PLUGIN_ID, uid } }], range: raw };
    const panes = JSON.stringify({ drilldown: pane });
    locationService.push(`/explore?${new URLSearchParams({ schemaVersion: '1', panes })}`);
  };

  return (
    <PluginPage actions={<DataSourcePicker pluginId={PLUGIN_ID} current={uid} noDefault onChange={(ds) => setUid(ds.uid)} />}>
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
