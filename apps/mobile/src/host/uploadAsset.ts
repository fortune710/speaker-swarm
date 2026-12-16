export interface UploadFile {
  uri: string;
  mime: string;
}

export interface UploadOptions {
  /** HTTP origin of the signaling server, e.g. `https://swarm.example.com`. */
  origin: string;
  code: string;
  nodeId: string;
  resumeToken: string;
  file: UploadFile;
  fetchFn?: typeof fetch;
}

/** Host-only upload of the chosen file to the room; the server then tells every node to load it. */
export async function uploadAsset(o: UploadOptions): Promise<{ assetId: string }> {
  const f = o.fetchFn ?? fetch;
  const blob = await (await f(o.file.uri)).blob();
  const res = await f(`${o.origin}/rooms/${o.code}/assets`, {
    method: "POST",
    headers: {
      "content-type": o.file.mime,
      "x-swarm-node-id": o.nodeId,
      "x-swarm-resume-token": o.resumeToken,
    },
    body: blob,
  });
  const body = (await res.json().catch(() => ({}))) as { assetId?: string; error?: string };
  if (!res.ok) throw new Error(`upload failed: ${body.error ?? res.status}`);
  if (!body.assetId) throw new Error("upload failed: the server returned no asset id");
  return { assetId: body.assetId };
}
