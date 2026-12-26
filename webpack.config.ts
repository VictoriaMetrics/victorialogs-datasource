import CopyWebpackPlugin from 'copy-webpack-plugin';
import DiagnosticsPlugin from 'diagnostics-webpack-plugin';
import path from 'path';
import ReplaceInFileWebpackPlugin from 'replace-in-file-webpack-plugin';
import type { Configuration } from 'webpack';
import { merge } from 'webpack-merge';

import grafanaConfig from './.config/webpack/webpack.config';

const PLUGIN_DIST_DIR = path.resolve(process.cwd(), 'plugins/victoriametrics-logs-datasource');
const DRILLDOWN_APP_ID = 'victoriametrics-logsdrilldown-app';
const DRILLDOWN_APP_DIST_DIR = path.resolve(process.cwd(), 'plugins', DRILLDOWN_APP_ID);

// The %VERSION%/%TODAY%/%PLUGIN_ID% substitution must run against the overridden
// output directory — the scaffold rules are reused as-is, only `dir` is redirected
const redirectReplace = (plugin: ReplaceInFileWebpackPlugin, dir: string) =>
  new ReplaceInFileWebpackPlugin(plugin.options.map((option) => ({ ...option, dir })));

const datasourceConfig = async (env): Promise<Configuration> => {
  const baseConfig = await grafanaConfig(env);

  baseConfig.plugins = baseConfig.plugins?.map((plugin) => {
    // The scaffold plugin fails the build on a lint error. `yarn lint` owns that
    // check, so the build reports lint errors as warnings
    if (plugin instanceof DiagnosticsPlugin) {
      return new DiagnosticsPlugin({ ...plugin.given, reportAs: { errors: 'warning' } });
    }
    if (plugin instanceof ReplaceInFileWebpackPlugin) {
      return redirectReplace(plugin, PLUGIN_DIST_DIR);
    }
    return plugin;
  });

  return merge(baseConfig, {
    // update output configuration
    // other configurations stay the same
    output: {
      ...baseConfig.output,
      path: PLUGIN_DIST_DIR,
      clean: {
        keep: new RegExp(`(.*?_(amd64|arm(64)?|s390x)(.exe)?|go_plugin_build_manifest)`),
      },
    },
  });
};

// Grafana does not allow an app inside a datasource plugin, so the Drilldown page is a plugin of its own.
// It has no chunks and no assets, so it needs only the plugins that copy its files and set its version
const drilldownAppConfig = async (env): Promise<Configuration> => {
  const baseConfig = await grafanaConfig(env);

  return {
    ...baseConfig,
    name: DRILLDOWN_APP_ID,
    context: path.resolve(process.cwd(), 'drilldown-app'),
    entry: { module: './module.tsx' },
    output: {
      ...baseConfig.output,
      path: DRILLDOWN_APP_DIST_DIR,
      publicPath: `public/plugins/${DRILLDOWN_APP_ID}/`,
      uniqueName: DRILLDOWN_APP_ID,
      clean: true,
    },
    plugins: baseConfig.plugins?.flatMap((plugin) => {
      if (plugin instanceof ReplaceInFileWebpackPlugin) {
        return redirectReplace(plugin, DRILLDOWN_APP_DIST_DIR);
      }
      return plugin instanceof CopyWebpackPlugin ? plugin : [];
    }),
  };
};

const config = (env) => Promise.all([datasourceConfig(env), drilldownAppConfig(env)]);

export default config;
