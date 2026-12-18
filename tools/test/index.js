// "node --test tools/test/" bu Node sürümlerinde klasörü modül olarak açar ve buraya gelir:
// klasördeki bütün *.test.js dosyalarını yükler. (Tek tek de çalışır: node --test tools/test/*.test.js)
import { readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
for (const name of readdirSync(dir).filter((f) => f.endsWith(".test.js")).sort()) {
  await import(pathToFileURL(join(dir, name)).href);
}
