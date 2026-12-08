package com.example;

import io.neow3j.devpack.Hash160;
import io.neow3j.devpack.Helper;
import io.neow3j.devpack.Runtime;
import io.neow3j.devpack.Storage;
import io.neow3j.devpack.StorageMap;
import io.neow3j.devpack.Transaction;
import io.neow3j.devpack.annotations.DisplayName;
import io.neow3j.devpack.annotations.EventParameterNames;
import io.neow3j.devpack.annotations.ManifestExtra;
import io.neow3j.devpack.annotations.OnDeployment;
import io.neow3j.devpack.annotations.OnNEP17Payment;
import io.neow3j.devpack.annotations.Permission;
import io.neow3j.devpack.annotations.Safe;
import io.neow3j.devpack.constants.NativeContract;
import io.neow3j.devpack.contracts.GasToken;
import io.neow3j.devpack.events.Event2Args;

@DisplayName("MyJavaContract")
@Permission(contract = "*", methods = "onNEP17Payment")
@Permission(nativeContract = NativeContract.GasToken, methods = "transfer")
@ManifestExtra(key = "author", value = "neo-field-guide")
public class MyJavaContract {

    static final StorageMap balances = new StorageMap((byte) 0x10);
    static final StorageMap meta = new StorageMap((byte) 0x01);

    @DisplayName("Mint")
    @EventParameterNames({"to", "amount"})
    static Event2Args<Hash160, Integer> onMint;

    @OnDeployment
    public static void deploy(Object data, boolean update) {
        if (!update) {
            Transaction tx = (Transaction) Runtime.getScriptContainer();
            meta.put(0, tx.sender);
        }
    }

    @Safe
    public static Hash160 owner() {
        return meta.getHash160(0);
    }

    @Safe
    public static int balanceOf(Hash160 holder) {
        return balances.getIntOrZero(holder.toByteString());
    }

    public static void mint(Hash160 to, int amount) {
        if (!Runtime.checkWitness(owner())) Helper.abort("only owner");
        if (amount <= 0) Helper.abort("amount must be positive");
        balances.put(to.toByteString(), balanceOf(to) + amount);
        onMint.fire(to, amount);
    }

    @OnNEP17Payment
    public static void onPayment(Hash160 from, int amount, Object data) {
        if (!Runtime.getCallingScriptHash().equals(new GasToken().getHash())) Helper.abort("only GAS");
    }

    // The contract accepts GAS, so it needs a way to send it on: before a security review it had none and
    // any GAS paid in was stuck (scripts/review_n3.py N3-LOCKED-FUNDS). Owner only; the transfer's result is
    // checked because a failed NEP-17 transfer returns false instead of throwing (G30).
    public static void withdraw(Hash160 to, int amount) {
        if (!Runtime.checkWitness(owner())) Helper.abort("only owner");
        if (!Hash160.isValid(to) || to.isZero()) Helper.abort("invalid recipient");
        if (amount <= 0) Helper.abort("amount must be positive");
        if (!new GasToken().transfer(Runtime.getExecutingScriptHash(), to, amount, null)) Helper.abort("GAS transfer failed");
    }
}
