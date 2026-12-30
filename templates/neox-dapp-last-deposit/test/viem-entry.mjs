// What web/app.js imports from viem; `npm run vendor` bundles just this into web/vendor/viem.js (tree-shaken).
export {
  createPublicClient, createWalletClient, custom, fallback, http, defineChain, parseAbi, parseEventLogs,
  getAddress, isAddress, BaseError, ContractFunctionRevertedError,
} from "viem";
