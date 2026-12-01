// Renderer entry. The whole app (every store that reads localStorage when its
// module evaluates) enters through the dynamic import below, so nothing can
// read a shared preference before this machine's store hydrated it (#145213),
// in the production chunk graph and in dev's unbundled ESM alike. Keep this
// file's static imports free of app modules.
import { showBootFailure } from './lib/boot-failure'
import { installStaleBundleReload } from './lib/stale-bundle-reload'
import { bootRenderer } from './lib/ui-preferences/boot'

// A tab left open across two rebuilds asks for chunks that were pruned: reload once.
installStaleBundleReload()

void bootRenderer(() => import('./main')).catch(showBootFailure)
