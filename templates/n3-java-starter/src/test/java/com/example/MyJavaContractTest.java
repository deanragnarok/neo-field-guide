package com.example;

import io.neow3j.contract.GasToken;
import io.neow3j.contract.SmartContract;
import io.neow3j.protocol.Neow3j;
import io.neow3j.protocol.core.response.InvocationResult;
import io.neow3j.protocol.core.response.NeoApplicationLog;
import io.neow3j.protocol.core.stackitem.StackItem;
import io.neow3j.test.ContractTest;
import io.neow3j.test.ContractTestExtension;
import io.neow3j.transaction.AccountSigner;
import io.neow3j.transaction.Transaction;
import io.neow3j.types.ContractParameter;
import io.neow3j.types.Hash160;
import io.neow3j.types.Hash256;
import io.neow3j.types.NeoVMStateType;
import io.neow3j.utils.Await;
import io.neow3j.wallet.Account;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.RegisterExtension;

import java.math.BigInteger;
import java.util.List;

import static io.neow3j.types.ContractParameter.hash160;
import static io.neow3j.types.ContractParameter.integer;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

// Runs MyJavaContract on a Neo-Express 3.10.1 node in Docker (image ghcr.io/neow3j/neow3j-test-docker:neoxp-3.10.1,
// pulled by Testcontainers). Colima: set DOCKER_HOST and TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE first (G120).
// devpack-test deploys with the genesis (committee) multisig unless a @DeployConfig sets a signer, so that
// multisig is owner() here and owner-only calls need addMultiSigWitness (G121).
@ContractTest(blockTime = 1, contracts = MyJavaContract.class)
public class MyJavaContractTest {

    @RegisterExtension
    static final ContractTestExtension ext = new ContractTestExtension();

    // Bob from neow3j test-tools' bundled default.neo-express (public test chain)
    static final String BOB = "NV1Q1dTdvzPbThPbSFz7zudTmsmgnCwX6c";

    SmartContract contract() { return ext.getDeployedContract(MyJavaContract.class); }

    @Test
    void ownerIsTheDeployer() throws Exception {
        // No @DeployConfig: devpack-test deploys with the genesis (committee) multisig account.
        Hash160 genesis = ext.getGenesisAccount().getMultiSigAccount().getScriptHash();
        InvocationResult r = contract().callInvokeFunction("owner").getInvocationResult();
        assertEquals(NeoVMStateType.HALT, r.getState());
        assertEquals(genesis, Hash160.fromAddress(r.getStack().get(0).getAddress()));
    }

    @Test
    void unknownBalanceIsZero() throws Exception {
        Hash160 bob = Hash160.fromAddress(BOB);
        assertEquals(BigInteger.ZERO, contract().callFunctionReturningInt("balanceOf", hash160(bob)));
    }

    @Test
    void ownerMintsAndEmitsEvent() throws Throwable { // getUnsignedTransaction() declares Throwable
        Neow3j n = ext.getNeow3j();
        ContractTestExtension.GenesisAccount g = ext.getGenesisAccount();
        Account multi = g.getMultiSigAccount();
        Account to = Account.create(); // random throwaway receiver; its key is never used
        Transaction tx = contract().invokeFunction("mint", hash160(to.getScriptHash()), integer(10))
                .signers(AccountSigner.calledByEntry(multi))
                .getUnsignedTransaction()
                .addMultiSigWitness(multi.getVerificationScript(), g.getSignerAccounts());
        Hash256 h = tx.send().getSendRawTransaction().getHash();
        Await.waitUntilTransactionIsExecuted(h, n);
        NeoApplicationLog.Execution ex = n.getApplicationLog(h).send().getApplicationLog().getExecutions().get(0);
        assertEquals(NeoVMStateType.HALT, ex.getState());
        assertEquals(1, ex.getNotifications().size());
        assertEquals("Mint", ex.getNotifications().get(0).getEventName());
        List<StackItem> ev = ex.getNotifications().get(0).getState().getList();
        assertEquals(to.getScriptHash(), Hash160.fromAddress(ev.get(0).getAddress()));
        assertEquals(BigInteger.TEN, ev.get(1).getInteger());
        assertEquals(BigInteger.TEN, contract().callFunctionReturningInt("balanceOf", hash160(to.getScriptHash())));
        System.out.println("    mint tx " + h + " gasconsumed " + ex.getGasConsumed());
    }

    // Security review: GAS paid to the contract must be able to leave it. Fails on the old build,
    // which had no withdraw method.
    @Test
    void ownerWithdrawsGasPaidIn() throws Throwable {
        Neow3j n = ext.getNeow3j();
        ContractTestExtension.GenesisAccount g = ext.getGenesisAccount();
        Account multi = g.getMultiSigAccount();
        GasToken gas = new GasToken(n);
        Hash160 c = contract().getScriptHash();
        BigInteger one = BigInteger.valueOf(100_000_000L);
        Hash256 pay = gas.transfer(multi, c, one).getUnsignedTransaction()
                .addMultiSigWitness(multi.getVerificationScript(), g.getSignerAccounts()).send().getSendRawTransaction().getHash();
        Await.waitUntilTransactionIsExecuted(pay, n);
        assertEquals(one, gas.getBalanceOf(c));
        Account to = Account.create(); // throwaway receiver; its key is never used
        Hash256 h = contract().invokeFunction("withdraw", hash160(to.getScriptHash()), integer(one))
                .signers(AccountSigner.calledByEntry(multi))
                .getUnsignedTransaction()
                .addMultiSigWitness(multi.getVerificationScript(), g.getSignerAccounts())
                .send().getSendRawTransaction().getHash();
        Await.waitUntilTransactionIsExecuted(h, n);
        assertEquals(NeoVMStateType.HALT, n.getApplicationLog(h).send().getApplicationLog().getExecutions().get(0).getState());
        assertEquals(one, gas.getBalanceOf(to.getScriptHash()));
        assertEquals(BigInteger.ZERO, gas.getBalanceOf(c));
        // Bob can't: test run with Bob as signer.
        InvocationResult r = contract().callInvokeFunction("withdraw",
                java.util.Arrays.asList(hash160(to.getScriptHash()), integer(1)),
                AccountSigner.calledByEntry(Hash160.fromAddress(BOB))).getInvocationResult();
        assertEquals(NeoVMStateType.FAULT, r.getState());
        assertTrue(r.getException().contains("only owner"), r.getException());
    }

    @Test
    void nonOwnerMintFaults() throws Exception {
        // Test run only (invokefunction with Bob as signer), so Bob needs no GAS.
        Hash160 bob = Hash160.fromAddress(BOB);
        InvocationResult r = contract().callInvokeFunction("mint",
                java.util.Arrays.asList(hash160(bob), integer(1)), AccountSigner.calledByEntry(bob)).getInvocationResult();
        assertEquals(NeoVMStateType.FAULT, r.getState());
        assertTrue(r.getException().contains("only owner"), r.getException());
    }

    @Test
    void zeroAmountFaultsForOwner() throws Exception {
        Hash160 genesis = ext.getGenesisAccount().getMultiSigAccount().getScriptHash();
        InvocationResult r = contract().callInvokeFunction("mint",
                java.util.Arrays.asList(hash160(genesis), integer(0)), AccountSigner.calledByEntry(genesis)).getInvocationResult();
        assertEquals(NeoVMStateType.FAULT, r.getState());
        assertTrue(r.getException().contains("amount must be positive"), r.getException());
    }
}
