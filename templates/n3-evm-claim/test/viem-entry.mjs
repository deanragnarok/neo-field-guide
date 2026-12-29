// What web/app.js needs from viem; `npm run vendor` bundles only this into web/vendor/viem.js.
export { recoverPublicKey, hashMessage, stringToHex } from "viem";
export { publicKeyToAddress } from "viem/accounts";
