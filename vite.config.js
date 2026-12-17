import { fileURLToPath } from "node:url";
import path from "node:path";
const here = path.dirname(fileURLToPath(import.meta.url));
export default {
  root: path.join(here, "web"),
  optimizeDeps: { exclude: ["@nervosnetwork/fiber-js"] },
  worker: { format: "es" },
  server: { allowedHosts: true, hmr: false },
  build: { rollupOptions: { input: {
    index: path.join(here, "web/index.html"),
    shop: path.join(here, "web/shop.html"),
    rep: path.join(here, "web/rep.html"),
    funder: path.join(here, "web/funder.html"),
    verify: path.join(here, "web/verify.html"),
  } } },
};
