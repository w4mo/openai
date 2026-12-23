import { MemoryAuditStore } from "../src/audit/store.js";
import { auditStoreContract } from "./audit-store.contract.js";

auditStoreContract("memory", async () => new MemoryAuditStore());
