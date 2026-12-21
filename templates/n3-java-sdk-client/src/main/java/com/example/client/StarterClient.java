package com.example.client;

import io.neow3j.contract.ContractManagement;
import io.neow3j.contract.GasToken;
import io.neow3j.contract.NefFile;
import io.neow3j.contract.SmartContract;
import io.neow3j.protocol.Neow3j;
import io.neow3j.protocol.ObjectMapperFactory;
import io.neow3j.protocol.core.response.ContractManifest;
import io.neow3j.protocol.core.response.InvocationResult;
import io.neow3j.protocol.core.response.NeoApplicationLog;
import io.neow3j.protocol.core.response.Notification;
import io.neow3j.protocol.core.stackitem.StackItem;
import io.neow3j.protocol.http.HttpService;
import io.neow3j.transaction.AccountSigner;
import io.neow3j.transaction.Transaction;
import io.neow3j.transaction.Witness;
import io.neow3j.transaction.exceptions.TransactionConfigurationException;
import io.neow3j.transaction.TransactionBuilder;
import io.neow3j.transaction.TransactionSubmission;
import io.neow3j.types.Hash160;
import io.neow3j.utils.Numeric;
import io.neow3j.wallet.Account;
import io.neow3j.wallet.nep6.NEP6Account;
import io.neow3j.wallet.nep6.NEP6Wallet;

import java.io.File;
import java.math.BigInteger;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collections;
import java.util.concurrent.ThreadLocalRandom;

import static io.neow3j.types.ContractParameter.hash160;
import static io.neow3j.types.ContractParameter.integer;

/**
 * Off-chain neow3j 3.25.x client for templates/n3-java-starter (owner / balanceOf / mint).
 *
 * Usage: StarterClient <command> [args]   (env: NEO_RPC, NEO_WALLET, NEO_ACCOUNT, NEO_WALLET_PASSWORD)
 *   info                                  node, sender, GAS balance
 *   deploy  <nef> <manifest.json>         deploy as NEO_ACCOUNT (prints CONTRACT=0x...)
 *   owner   <contract>                    read owner()
 *   balance <contract> <address>          read balanceOf()
 *   mint    <contract> <to> <amount>      mint as NEO_ACCOUNT (CalledByEntry), wait, check HALT + Mint event
 *   dryrun-mint <contract> <signerAddress> <to> <amount>
 *                                         invokescript only, no key needed (e.g. a non-owner signer)
 *   send-faulting-mint <contract> <to> <amount>
 *                                         sends even if the test run FAULTs, to show TransactionSubmission
 *                                         on an on-chain FAULT (local chains only)
 *   mint-anynode <contract> <to> <amount> mint with signForAnyNode instead of stock sign(): the fee is estimated
 *                                         with the account's real verification script (G80; for neow3j <= 3.25.1
 *                                         on NeoGo nodes, or as the pattern for hash-only signers)
 *   builder-fee <address>                 stock TransactionBuilder.getUnsignedTransaction() for a hash-only
 *                                         signer: works on C# nodes, fails on NeoGo nodes (G80)
 *   fees <address>                        read-only network fee estimates for a GAS balanceOf call, three ways:
 *                                         stock builder with a hash-only signer, stock builder with the account's
 *                                         verification script (from NEO_WALLET, no password, nothing decrypted),
 *                                         and signForAnyNode's estimate. Nothing is signed or sent.
 * The password is read from an env var, never from argv, and no key material is printed.
 */
public class StarterClient {

    static Neow3j neow3j;

    public static void main(String[] args) throws Throwable {
        if (args.length == 0) { usage(); }
        neow3j = Neow3j.build(new HttpService(env("NEO_RPC", "http://127.0.0.1:30333")));
        switch (args[0]) {
            case "info": info(); break;
            case "deploy": deploy(args[1], args[2]); break;
            case "owner": owner(args[1]); break;
            case "balance": balance(args[1], args[2]); break;
            case "mint": mint(args[1], args[2], new BigInteger(args[3]), false); break;
            case "send-faulting-mint": mint(args[1], args[2], new BigInteger(args[3]), true); break;
            case "mint-anynode": mintAnyNode(args[1], args[2], new BigInteger(args[3])); break;
            case "builder-fee": builderFee(args[1]); break;
            case "fees": fees(args[1]); break;
            case "dryrun-mint": dryrunMint(args[1], args[2], args[3], new BigInteger(args[4])); break;
            default: usage();
        }
        neow3j.shutdown();
    }

    static void usage() {
        System.err.println("usage: StarterClient info|deploy|owner|balance|mint|mint-anynode|dryrun-mint|send-faulting-mint|builder-fee|fees ...");
        System.exit(2);
    }

    static String env(String k, String def) {
        String v = System.getenv(k);
        if (v == null || v.isEmpty()) {
            if (def == null) throw new IllegalStateException("set " + k);
            return def;
        }
        return v;
    }

    /**
     * Loads one account from a NEP-6 wallet and decrypts only that account.
     * Not Wallet.fromNEP6Wallet(): it throws "does not contain any default account" unless an account has
     * isDefault=true, and NeoGo (and other) wallets often have none (G81).
     */
    static Account sender() throws Exception {
        NEP6Wallet nep6 = ObjectMapperFactory.getObjectMapper().readValue(new File(env("NEO_WALLET", null)), NEP6Wallet.class);
        String address = env("NEO_ACCOUNT", null);
        NEP6Account entry = nep6.getAccounts().stream().filter(a -> a.getAddress().equals(address)).findFirst()
                .orElseThrow(() -> new IllegalStateException("account " + address + " not in wallet"));
        Account a = Account.fromNEP6Account(entry);
        a.decryptPrivateKey(env("NEO_WALLET_PASSWORD", null), nep6.getScrypt());  // use the wallet's scrypt params
        return a;
    }

    static void info() throws Exception {
        System.out.println("node=" + neow3j.getVersion().send().getVersion().getUserAgent());
        System.out.println("magic=" + neow3j.getNetworkMagic() + " blocks=" + neow3j.getBlockCount().send().getBlockCount());
        Hash160 h = Hash160.fromAddress(env("NEO_ACCOUNT", null));
        // neow3j 3.25.0+: toString() has the 0x prefix, toUnprefixedString() is the old form.
        System.out.println("sender=" + h.toAddress() + " hash=" + h + " unprefixed=" + h.toUnprefixedString());
        GasToken gas = new GasToken(neow3j);
        System.out.println("gas=" + gas.fromBaseUnits(gas.getBalanceOf(h)).toPlainString());
    }

    static void deploy(String nefPath, String manifestPath) throws Throwable {
        Account acct = sender();
        NefFile nef = NefFile.readFromFile(new File(nefPath));
        ContractManifest manifest = ObjectMapperFactory.getObjectMapper()
                .readValue(new File(manifestPath), ContractManifest.class);
        Hash160 expected = SmartContract.calcContractHash(acct.getScriptHash(), nef.getCheckSumAsInteger(), manifest.getName());
        TransactionBuilder b = new ContractManagement(neow3j).deploy(nef, manifest)
                .signers(AccountSigner.calledByEntry(acct));
        // Stock sign() with a signer built from the Account: works on C# and NeoGo nodes from neow3j 3.25.2 (G80).
        TransactionSubmission sub = b.sign()
                .send()                              // 3.25: returns TransactionSubmission
                .await(Duration.ofSeconds(60));      // throws if the node rejected the tx
        report("deploy", sub);
        System.out.println("CONTRACT=" + expected);  // 0x-prefixed display order (3.25 toString)
        System.out.println("exists=" + (neow3j.getContractState(expected).send().getContractState() != null));
    }

    static void owner(String contract) throws Exception {
        Hash160 o = new SmartContract(new Hash160(contract), neow3j).callFunctionReturningScriptHash("owner");
        System.out.println("owner=" + o.toAddress());
    }

    static void balance(String contract, String addr) throws Exception {
        BigInteger b = new SmartContract(new Hash160(contract), neow3j)
                .callFunctionReturningInt("balanceOf", hash160(Hash160.fromAddress(addr)));
        System.out.println("balance=" + b);
    }

    static void mint(String contract, String to, BigInteger amount, boolean allowFault) throws Throwable {
        Account acct = sender();
        if (allowFault) neow3j.allowTransmissionOnFault();
        TransactionBuilder b = new SmartContract(new Hash160(contract), neow3j)
                .invokeFunction("mint", hash160(Hash160.fromAddress(to)), integer(amount))
                .signers(AccountSigner.calledByEntry(acct));
        // sign() runs invokescript first and throws TransactionConfigurationException on a FAULT
        // unless allowTransmissionOnFault() is set.
        TransactionSubmission sub = b.sign().send().await(Duration.ofSeconds(60));
        report("mint", sub);
    }

    /**
     * Same result as TransactionBuilder.sign() for one single-sig signer, built from public API (G80).
     * Not needed with neow3j 3.25.2+ and a signer made from an Account. Use it when stock sign() can't estimate
     * through a NeoGo node: neow3j 3.25.1 and earlier (every signer), or a hash-only signer in any version, where
     * neow3j sends calculatenetworkfee a witness built from a dummy public key and NeoGo refuses it ("witness hash
     * mismatch"). Here the fee is estimated with the account's real verification script and an empty invocation
     * script, which C# and NeoGo nodes both accept.
     */
    static Transaction signForAnyNode(TransactionBuilder b, Account acct) throws Exception {
        Transaction tx = unsignedForAnyNode(b, acct);
        return tx.addWitness(acct);   // signs getHashData() (network magic from the node)
    }

    /** The fee-estimating half of signForAnyNode: needs the account's verification script, not its key. */
    static Transaction unsignedForAnyNode(TransactionBuilder b, Account acct) throws Exception {
        if (b.getSigners().size() != 1) throw new IllegalArgumentException("one signer only in this helper");
        // System fee: the test run's GasConsumed, exactly as sign() does (no margin, see G58 for Neo-Express).
        InvocationResult r = b.callInvokeScript().getInvocationResult();
        if (r.hasStateFault() && !neow3j.transmissionOnFaultIsAllowed()) {
            throw new TransactionConfigurationException("The vm exited due to the following exception: " + r.getException());
        }
        long sysfee = Long.parseLong(r.getGasConsumed());
        long vub = neow3j.getBlockCount().send().getBlockCount().longValue() + neow3j.getMaxValidUntilBlockIncrement() - 1;
        long nonce = ThreadLocalRandom.current().nextLong(1L << 32);
        Transaction probe = new Transaction(neow3j, (byte) 0, nonce, vub, b.getSigners(), sysfee, 0,
                new ArrayList<>(), b.getScript(),
                new ArrayList<>(Collections.singletonList(new Witness(new byte[0], acct.getVerificationScript().getScript()))));
        long netfee = neow3j.calculateNetworkFee(Numeric.toHexStringNoPrefix(probe.toArray())).send()
                .getNetworkFee().getNetworkFee().longValue();
        return new Transaction(neow3j, (byte) 0, nonce, vub, b.getSigners(), sysfee, netfee,
                new ArrayList<>(), b.getScript(), new ArrayList<>());
    }

    /** mint, signed with signForAnyNode instead of stock sign(). */
    static void mintAnyNode(String contract, String to, BigInteger amount) throws Throwable {
        Account acct = sender();
        TransactionBuilder b = new SmartContract(new Hash160(contract), neow3j)
                .invokeFunction("mint", hash160(Hash160.fromAddress(to)), integer(amount))
                .signers(AccountSigner.calledByEntry(acct));
        TransactionSubmission sub = signForAnyNode(b, acct).send().await(Duration.ofSeconds(60));
        report("mint-anynode", sub);
    }

    /** Read-only: the three ways to estimate the network fee, for one GAS balanceOf call. No key is decrypted. */
    static void fees(String address) throws Throwable {
        Hash160 h = Hash160.fromAddress(address);
        System.out.println("node=" + neow3j.getVersion().send().getVersion().getUserAgent());
        NEP6Wallet nep6 = ObjectMapperFactory.getObjectMapper().readValue(new File(env("NEO_WALLET", null)), NEP6Wallet.class);
        NEP6Account entry = nep6.getAccounts().stream().filter(a -> a.getAddress().equals(address)).findFirst()
                .orElseThrow(() -> new IllegalStateException("account " + address + " not in wallet"));
        Account acct = Account.fromNEP6Account(entry);   // verification script only, key stays encrypted
        String[] names = {"stock-hash-only", "stock-account", "anynode"};
        for (String n : names) {
            TransactionBuilder b = new GasToken(neow3j).invokeFunction("balanceOf", hash160(h))
                    .signers(n.equals("stock-hash-only") ? AccountSigner.calledByEntry(h) : AccountSigner.calledByEntry(acct));
            try {
                Transaction tx = n.equals("anynode") ? unsignedForAnyNode(b, acct) : b.getUnsignedTransaction();
                System.out.println(n + " ok netfee=" + tx.getNetworkFee() + " sysfee=" + tx.getSystemFee());
            } catch (Throwable e) {
                System.out.println(n + " failed: " + e.getMessage());
            }
        }
    }

    /** The stock path, for comparison: fee estimation only, hash-only signer, no key needed. */
    static void builderFee(String address) throws Throwable {
        Hash160 h = Hash160.fromAddress(address);
        TransactionBuilder b = new GasToken(neow3j).invokeFunction("balanceOf", hash160(h))
                .signers(AccountSigner.calledByEntry(h));
        try {
            Transaction tx = b.getUnsignedTransaction();
            System.out.println("builder-fee ok netfee=" + tx.getNetworkFee() + " sysfee=" + tx.getSystemFee());
        } catch (Exception e) {
            System.out.println("builder-fee failed: " + e.getMessage());
        }
    }

    static void dryrunMint(String contract, String signer, String to, BigInteger amount) throws Exception {
        InvocationResult r = new SmartContract(new Hash160(contract), neow3j)
                .invokeFunction("mint", hash160(Hash160.fromAddress(to)), integer(amount))
                .signers(AccountSigner.calledByEntry(Hash160.fromAddress(signer)))
                .callInvokeScript().getInvocationResult();
        System.out.println("dryrun state=" + r.getState() + " gas=" + r.getGasConsumed() + " exception=" + r.getException());
    }

    static void report(String what, TransactionSubmission sub) throws Exception {
        NeoApplicationLog log = sub.getApplicationLog();
        NeoApplicationLog.Execution ex = log.getFirstExecution();
        System.out.println(what + " tx=" + sub.getTxId() + " height=" + sub.getBlockHeight()
                + " sysfee=" + sub.getTransaction().getSystemFee() + " netfee=" + sub.getTransaction().getNetworkFee()
                + " gasconsumed=" + ex.getGasConsumed() + " halted=" + sub.hasHalted()
                + (ex.getException() != null ? " exception=" + ex.getException() : ""));
        for (Notification n : ex.getNotifications()) {
            StringBuilder s = new StringBuilder();
            for (StackItem i : n.getState().getList()) {
                // A 20-byte ByteString is usually a Hash160 (stored order, G12): show it as an address.
                String v = i.getType().name().equals("BYTE_STRING") && i.getByteArray().length == 20
                        ? i.getAddress() : String.valueOf(i.getValue());
                s.append(i.getType()).append(':').append(v).append(' ');
            }
            System.out.println("event " + n.getEventName() + " from " + n.getContract() + " [" + s.toString().trim() + "]");
        }
    }
}
