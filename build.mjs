import { build } from 'esbuild'
await build({
  entryPoints: ['web/app.jsx'],
  bundle: true,
  outdir: 'dist',
  minify: true,
  legalComments: 'eof',
  target: ['chrome116', 'edge116'],
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
})
