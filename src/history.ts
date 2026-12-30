import { calibration } from '@filoz/synapse-sdk'
import {
  BaseError,
  BlockNotFoundError,
  ContractFunctionRevertedError,
  HttpRequestError,
  RpcRequestError,
  TimeoutError,
  TransactionReceiptNotFoundError,
  createPublicClient,
  http,
} from 'viem'

export function historyClient(url: string) {
  return createPublicClient({
    chain: calibration,
    transport: http(url, { retryCount: 1, timeout: 12000 }),
  })
}
export type HistoryClient = ReturnType<typeof historyClient>

function unavailable(error: unknown) {
  if (!(error instanceof BaseError)) return false
  if (error.walk((e) => e instanceof ContractFunctionRevertedError))
    return false
  return Boolean(
    error.walk(
      (e) =>
        e instanceof TransactionReceiptNotFoundError ||
        e instanceof BlockNotFoundError ||
        e instanceof TimeoutError ||
        e instanceof HttpRequestError ||
        e instanceof RpcRequestError,
    ),
  )
}

// Restart the whole read on the next provider only on missing history or
// transport failures. Never turn a failed evidence check into a retry.
export async function withHistory<T>(
  read: (rpc: HistoryClient) => Promise<T>,
  urls = process.env.CALIBRATION_RPC_URL
    ? [process.env.CALIBRATION_RPC_URL]
    : [
        calibration.rpcUrls.drpc.http[0],
        calibration.rpcUrls.default.http[0],
        'https://calibration.filfox.info/rpc/v1',
      ],
) {
  for (const url of urls) {
    const rpc = historyClient(url)
    try {
      if ((await rpc.getChainId()) !== 314159) throw Error('Calibration only')
      return await read(rpc)
    } catch (error) {
      if (!unavailable(error)) throw error
    }
  }
  throw Error(
    'Calibration history unavailable. Set CALIBRATION_RPC_URL to a Calibration archive RPC with historical receipts and state. No live result verified.',
  )
}
