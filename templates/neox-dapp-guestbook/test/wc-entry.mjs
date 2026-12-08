// What web/walletconnect.js loads; `npm run vendor` bundles this into web/vendor/walletconnect.js.
// The WalletConnect EIP-1193 provider without Reown's QR modal (showQrModal: false; the page draws its own
// QR code), so @reown/appkit is left out of the bundle (`--external`; it is only loaded for the modal).
export { EthereumProvider } from "@walletconnect/ethereum-provider";
import qrcode from "qrcode-generator";

/** QR code (error correction M) as an SVG string. WalletConnect URIs are ~200 characters. */
export function qrSvg(text) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
}
