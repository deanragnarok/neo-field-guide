// What web/walletconnect.js loads; `npm run vendor` bundles this into web/vendor/walletconnect.js.
// CoZ's dApp SDK 3.3.4 pins @walletconnect/sign-client 2.13.0 (2024); package.json overrides it to 2.26.1
// (works with CoZ's wallet SDK 4.4.2, checked over the real relay 2026-12-07; see recipes/n3-dapp-nep17.md).
import WcSdkModule from "@cityofzion/wallet-connect-sdk-core";
import qrcode from "qrcode-generator";

export const WcSdk = WcSdkModule.WcSdk ?? WcSdkModule.default ?? WcSdkModule;

/** QR code (error correction M) as an SVG string. WalletConnect URIs are ~200 characters. */
export function qrSvg(text) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
}
