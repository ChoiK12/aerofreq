/**
 * One-time downloader for Esri KR_MDL line. Run from your project root:
 *   node import_mdl.mjs
 * It writes a local source file src/data/kr/mdl.geojson.json.
 * At runtime AeroFreq has no dependency on the ArcGIS REST service.
 */
import { writeFile, rename } from 'node:fs/promises';
import { resolve } from 'node:path';

const endpoint = 'https://portal.esrikr.com/arcgis/rest/services/Hosted/KR_MDL_DMZ/FeatureServer/0/query';
const url = new URL(endpoint);
for (const [k,v] of Object.entries({where:'1=1',outFields:'objectid',returnGeometry:'true',outSR:'4326',f:'geojson'})) url.searchParams.set(k,v);
const response = await fetch(url, {signal:AbortSignal.timeout(30000)});
if (!response.ok) throw new Error(`ArcGIS HTTP ${response.status}`);
const geojson = await response.json();
if (geojson.error) throw new Error(`ArcGIS API: ${JSON.stringify(geojson.error)}`);
if (geojson.type !== 'FeatureCollection' || !Array.isArray(geojson.features) || geojson.features.length === 0) throw new Error('빈 GeoJSON 또는 지원되지 않는 응답');
function lines(g) {
  if (g?.type === 'LineString') return [g.coordinates];
  if (g?.type === 'MultiLineString') return g.coordinates;
  return [];
}
const allLines=geojson.features.flatMap(f => lines(f.geometry));
const coords=allLines.flat();
if (!allLines.length || coords.length < 30 || !coords.every(p => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && p[1] > 37 && p[1] < 40 && p[0] > 125 && p[0] < 130)) throw new Error('KR_MDL 좌표 형식·범위를 검증하지 못했습니다. 기존 파일은 변경하지 않았습니다.');
const target=resolve('src/data/kr/mdl.geojson.json');
const tmp=target+'.tmp';
await writeFile(tmp,JSON.stringify(geojson,null,2)+'\n','utf8');
await rename(tmp,target);
console.log(`MDL 데이터 저장 완료: ${target} (${geojson.features.length} features, ${coords.length} points)`);
console.log('이후 npm.cmd run dev -- --host 또는 npm.cmd run build 를 실행하세요.');
