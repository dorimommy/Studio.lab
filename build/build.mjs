// Compiles TypeScript/TSX sources in src/ into dist/ IIFE bundles.
//
// core.js and core-main.js are byte-identical on purpose: Chromium deduplicates
// a script URL across content_scripts entries within one frame, so two filenames
// ensure injection in both ISOLATED and MAIN worlds.
import { build } from 'esbuild';

const common = {
  bundle: true,
  format: 'iife',
  target: 'chrome116',
  jsxFactory: 'h',
  jsxFragment: 'Fragment',
};

await build({ ...common, entryPoints: ['src/sdk/core.ts'], globalName: 'StudioLabCore', outfile: 'dist/core.js' });
await build({ ...common, entryPoints: ['src/sdk/core.ts'], globalName: 'StudioLabCore', outfile: 'dist/core-main.js' });
await build({ ...common, entryPoints: ['src/sdk/registry.ts'], outfile: 'dist/registry.js' });
await build({ ...common, entryPoints: ['src/sdk/answers/index.ts'], globalName: 'StudioLabAnswers', outfile: 'dist/answers.js' });
await build({ ...common, entryPoints: ['src/sdk/answers/generation.ts'], globalName: 'StudioLabAnswerGeneration', outfile: 'dist/answers-main.js' });
await build({ ...common, entryPoints: ['src/background/catalog-schema.ts'], globalName: 'StudioLabCatalogSchema', outfile: 'dist/catalog-schema.js' });
await build({ ...common, entryPoints: ['src/background/index.ts'], outfile: 'dist/background.js' });
await build({ ...common, entryPoints: ['src/pages/account.ts'], outfile: 'dist/pages/account.js' });
await build({ ...common, entryPoints: ['src/pages/catalog.ts'], outfile: 'dist/pages/catalog.js' });
await build({ ...common, entryPoints: ['src/pages/theme-preview.ts'], outfile: 'dist/pages/theme-preview.js' });
await build({ ...common, entryPoints: ['src/main/rpc-transport.ts'], outfile: 'dist/main/rpc-transport.js' });
await build({ ...common, entryPoints: ['src/main/early-chat-visibility.ts'], outfile: 'dist/main/early-chat-visibility.js' });
await build({ ...common, entryPoints: ['src/main/initial-chat-render.ts'], outfile: 'dist/main/initial-chat-render.js' });
await build({ ...common, entryPoints: ['src/main/progressive-chat-render.ts'], outfile: 'dist/main/progressive-chat-render.js' });
await build({ ...common, entryPoints: ['src/main/interceptor.ts'], outfile: 'dist/main/interceptor.js' });

const features = [
  'settings/i18n-system',
  'settings/settings-select',
  'settings/initial-chat-render-settings',
  'settings/telemetry-blocker',
  'settings/ui-cleaner',
  'settings/default-profile',
  'settings/native-settings',
  'answers/interactive-answers',
  'theme/theme-i18n',
  'theme/theme-images',
  'theme/theme-presets',
  'theme/theme-engine',
  'theme/theme-editor-ui',
  'theme/custom-theme',
  'export/chat-export',
  'chat/response-recovery',
  'chat/optimizer-smart',
  'chat/optimizer-hard',
  'chat/chat-cleanup',
  'chat/response-history',
  'chat/scroll-bottom',
  'chat/word-counter',
  'chat/limit-tracker',
  'chat/turn-colors',
  'chat/text-formatter',
  'chat/draft-saver',
  'chat/modern-web-chat'
];
for (const feature of features) {
  await build({ ...common, entryPoints: [`src/features/${feature}.ts`], outfile: `dist/features/${feature}.js` });
}
await build({ ...common, entryPoints: ['src/features/settings/shell.ts'], outfile: 'dist/shell.js' });

console.log('built dist/core*.js + dist/registry.js + dist/answers*.js + dist/catalog-schema.js + dist/background.js + dist/pages/*.js + dist/main/*.js + dist/features/**/*.js + dist/shell.js');
