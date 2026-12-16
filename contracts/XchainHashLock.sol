// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.30;

/// @title Hash locks for cross-chain swaps with xchain.
/// @notice ETH locked here goes to `recipient` if someone shows a 32-byte secret whose SHA-256 is `hash` before
/// `until`; after `until` it can only go back to `sender`. SHA-256 (not keccak) so the same secret works on
/// xchain and Bitcoin. Anyone may send the claim or refund transaction: the ETH always goes to the address fixed
/// in the lock, so a helper paying the fee cannot redirect it.
/// @dev No owner, no upgrades, no fees, no tokens. Each lock is paid out once.
contract XchainHashLock {
    struct Lock {
        address sender;
        address recipient;
        uint256 amount;
        bytes32 hash;
        uint64 until;
        uint8 state;    // 0 none, 1 open, 2 claimed, 3 refunded
        bytes32 secret; // set on claim
    }

    uint256 public constant MAX_TIME = 30 days;

    mapping(bytes32 => Lock) private locks;

    event Locked(bytes32 indexed id, address indexed sender, address indexed recipient, uint256 amount, bytes32 hash, uint64 until);
    event Claimed(bytes32 indexed id, bytes32 secret);
    event Refunded(bytes32 indexed id);

    error BadLock();
    error Exists();
    error NotOpen();
    error TooLate();
    error TooEarly();
    error WrongSecret();
    error PayFailed();

    /// @notice The id of a lock: known in advance by both sides of a swap.
    function lockId(address sender, address recipient, uint256 amount, bytes32 hash, uint64 until) public pure returns (bytes32) {
        return keccak256(abi.encode(sender, recipient, amount, hash, until));
    }

    /// @notice Lock the ETH sent with this call for `recipient`, until the unix time `until` (at most 30 days ahead).
    function lock(address recipient, bytes32 hash, uint64 until) external payable returns (bytes32 id) {
        if (msg.value == 0 || recipient == address(0) || hash == bytes32(0)) revert BadLock();
        if (until <= block.timestamp || until > block.timestamp + MAX_TIME) revert BadLock();
        id = lockId(msg.sender, recipient, msg.value, hash, until);
        if (locks[id].state != 0) revert Exists();
        locks[id] = Lock(msg.sender, recipient, msg.value, hash, until, 1, bytes32(0));
        emit Locked(id, msg.sender, recipient, msg.value, hash, until);
    }

    /// @notice Pay a lock to its recipient with the secret. The secret becomes public.
    function claim(bytes32 id, bytes32 secret) external {
        Lock storage l = locks[id];
        if (l.state != 1) revert NotOpen();
        if (block.timestamp >= l.until) revert TooLate();
        if (sha256(abi.encodePacked(secret)) != l.hash) revert WrongSecret();
        l.state = 2;
        l.secret = secret;
        emit Claimed(id, secret);
        (bool ok, ) = payable(l.recipient).call{value: l.amount}("");
        if (!ok) revert PayFailed();
    }

    /// @notice After `until`, send a lock back to its sender.
    function refund(bytes32 id) external {
        Lock storage l = locks[id];
        if (l.state != 1) revert NotOpen();
        if (block.timestamp < l.until) revert TooEarly();
        l.state = 3;
        emit Refunded(id);
        (bool ok, ) = payable(l.sender).call{value: l.amount}("");
        if (!ok) revert PayFailed();
    }

    /// @notice Everything about a lock (state 0 if there is none).
    function getLock(bytes32 id) external view returns (Lock memory) {
        return locks[id];
    }
}
