const shared = {
  platform: 'node',
  external: [/^node:/, /^@modelcontextprotocol\//, '@resvg/resvg-js', 'zod', 'd3-delaunay', 'simplex-noise'],
}

export default [
  { ...shared, input: 'src/mcp/index.ts', output: { file: 'dist-mcp/index.js', format: 'esm' } },
  // Modo hospedado (VPS): MCP via Streamable HTTP + live-preview por sessão.
  { ...shared, input: 'src/mcp/http.ts', output: { file: 'dist-mcp/http.js', format: 'esm' } },
]
