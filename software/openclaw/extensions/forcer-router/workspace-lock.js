import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    if (error.code === "EPERM") return true;
    throw error;
  }
}

async function removeDirectoryIfEmpty(directory) {
  try {
    await fs.rmdir(directory);
  } catch (error) {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) throw error;
  }
}

async function removeOwner(directory, owner) {
  try {
    await fs.unlink(path.join(directory, owner));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  await removeDirectoryIfEmpty(directory);
}

export async function withWorkspaceLock(workspace, operation) {
  const lock = path.join(workspace, ".forcer-lock");
  const candidate = await fs.mkdtemp(path.join(workspace, ".forcer-lock-"));
  const owner = `${process.pid}-${randomUUID()}`;
  let acquired = false;

  try {
    await fs.writeFile(path.join(candidate, owner), "", { flag: "wx" });
    const deadline = Date.now() + 10_000;
    // Publish a populated directory so another writer can always identify its owner.
    while (!acquired) {
      try {
        await fs.rename(candidate, lock);
        acquired = true;
      } catch (error) {
        if (!["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes(error.code)) throw error;
        const entries = await fs.readdir(lock).catch((readError) => {
          if (readError.code !== "ENOENT") throw readError;
          return [];
        });
        const [currentOwner] = entries;
        if (!currentOwner) {
          await removeDirectoryIfEmpty(lock);
        } else {
          const pid = /^([1-9]\d*)-[\da-f-]{36}$/.exec(currentOwner)?.[1];
          if (!pid || entries.length !== 1) throw new Error("invalid FORCER workspace lock");
          // Remove only the observed owner's file. A replacement owner has a distinct name.
          if (!isAlive(Number(pid))) await removeOwner(lock, currentOwner);
        }
        if (Date.now() >= deadline) throw new Error("FORCER workspace is busy");
        await delay(25);
      }
    }
    return await operation();
  } finally {
    await removeOwner(acquired ? lock : candidate, owner);
  }
}
