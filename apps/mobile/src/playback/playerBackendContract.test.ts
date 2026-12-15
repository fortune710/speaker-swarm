import { FakeBackend } from "./FakeBackend";
import { runPlayerBackendContract } from "./playerBackendContract";

runPlayerBackendContract("FakeBackend", () => new FakeBackend());
