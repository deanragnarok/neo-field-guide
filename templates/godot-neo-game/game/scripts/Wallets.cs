using Neo.Network.P2P.Payloads;
using NeoGame.Shared;

namespace NeoGame;

// What the game needs from a player's wallet. The game never holds the player's key in a real build:
// desktop/mobile builds connect a wallet app (WalletConnect, see README), web builds call NeoLine/MetaMask
// through the JavaScript bridge (web/ project). test/ has stand-ins for headless runs.
public interface IN3Wallet
{
    string Address { get; }
    Task<Nep20Response> AuthenticateAsync(Nep20Challenge challenge);                  // NEP-21 authenticate()
    Task<Neo.UInt256> InvokeAsync(byte[] script, Signer[] signers);                    // NEP-21 invoke()
}

public interface IEvmWallet
{
    string Address { get; }
    Task<string> SignMessageAsync(string message);                                     // personal_sign
    Task<string> SendTransactionAsync(string to, System.Numerics.BigInteger valueWei, string data,
                                     System.Numerics.BigInteger maxPriorityFeePerGas, System.Numerics.BigInteger maxFeePerGas);   // eth_sendTransaction
}
