// Reusable in-memory MCP test client harness for end-to-end tool/resource/prompt tests.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { expect } from 'vitest'
import { createMapMcpServer } from './server'

export function parseTextContent(result: Awaited<ReturnType<Client['callTool']>>) {
  const content = result.content as { type: string; text?: string }[]
  const text = content.find((c) => c.type === 'text')?.text
  expect(text).toBeDefined()
  return JSON.parse(text!)
}

export async function setupClient(workdir?: string) {
  const { server, session, liveBridge } = createMapMcpServer({ workdir })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test-client', version: '0.1.0' })
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  return { client, server, session, liveBridge }
}
