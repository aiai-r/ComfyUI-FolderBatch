import assert from "node:assert/strict";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { TwoStageQueue } from "../web/modules/two_stage_queue.js";

// Run only against an isolated test server and a temporary folder with a.txt/b.txt.
const [baseUrl, root] = process.argv.slice(2);
if (!baseUrl || !root) throw new Error("Usage: node test_two_stage_live.mjs URL TEMP_FOLDER");
const folder = path.join(root, "titles");
const socket = new WebSocket(baseUrl.replace("http", "ws") + "/ws");
const api = new EventTarget();
let clientId;
const connected = new Promise(resolve => {
    socket.addEventListener("message", event => {
        const frame = JSON.parse(event.data);
        if (frame.type === "status" && frame.data.sid) {
            clientId = frame.data.sid;
            resolve();
        }
        api.dispatchEvent(new CustomEvent(frame.type, { detail: frame.data }));
    });
});
await connected;
const submissions = [];
api.queuePrompt = async (number, prompt) => {
    submissions.push(prompt);
    const response = await fetch(baseUrl + "/prompt", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            prompt: prompt.output, client_id: clientId,
            workflow_metadata: { workflow_id: prompt.workflow.id },
            extra_data: { extra_pnginfo: { workflow: prompt.workflow } },
        }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(JSON.stringify(body));
    return body;
};

try {
    for (const shouldFail of [false, true]) {
        for (const name of ["a", "b"]) await writeFile(path.join(folder, `${name}.txt`), `title-${name}`, "utf8");
        const otherFolder = path.join(root, "other");
        await mkdir(otherFolder, { recursive: true });
        const config = { queue_node_id: "1", first_output_id: "4", second_output_id: "7" };
        const output = {
            "1": { class_type: "FolderBatch Sync Queue", inputs: {
                common_folder: folder, sync_mode: "By Name", missing_policy: "Skip", sort_by: "Name", order_by: "A-Z",
                use_image: true, image_folder: "", image_extension: "*.png", use_text: true, text_folder: "", text_extension: "*.txt",
                text_unit_mode: "file", skip_empty_lines: true, use_video: false, video_folder: "", video_extension: "*.mp4",
                use_audio: false, audio_folder: "", audio_extension: "*.wav", start_at: 0, auto_queue: false,
            } },
            "4": { class_type: "FolderBatch Append Text", inputs: { folder: shouldFail ? otherFolder : folder, text_path: ["1", 3], text: "tag-test" } },
            "5": { class_type: "FolderBatch Load Text", inputs: { text_path: ["1", 3], skip_empty_lines: true } },
            "7": { class_type: "PreviewAny", inputs: { source: ["5", 0] } },
            "8": { class_type: "FolderBatch Two Stage Queue", inputs: config },
        };
        const graph = {
            id: "62acde11-1c8a-4b4a-a7c8-697305b48629",
            nodes: [{ id: "1", mode: 0 }, { id: "4", mode: 2 }, { id: "7", mode: 2 }, { id: "8", mode: 0 }],
            getNodeById(id) { return this.nodes.find(node => String(node.id) === String(id)); },
        };
        const node = { id: "8", graph, mode: 0 };
        const workflow = () => ({ id: graph.id, nodes: structuredClone(graph.nodes) });
        const app = { rootGraph: graph, graph, async graphToPrompt() { return { output: structuredClone(output), workflow: workflow() }; } };
        const controller = new TwoStageQueue(node, app, api);
        const previews = [];
        const previewListener = event => {
            if (event.detail.node === "7") previews.push(event.detail.output.text[0]);
        };
        api.addEventListener("executed", previewListener);
        const initialCount = submissions.length;
        let timer;
        const finished = new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error("Two-stage live test timed out")), 30000);
            controller.onStatus = status => {
                if (status.startsWith("Completed") || status.startsWith("Stopped")) resolve(status);
            };
        });
        try {
            await api.queuePrompt(0, { output: { "1": output["1"], "8": output["8"] }, workflow: workflow() });
            const status = await finished;
            if (shouldFail) {
                assert.match(status, /Stopped at stage 1, item 1/);
                assert.equal(submissions.length - initialCount, 2);
                assert.deepEqual(previews, []);
                assert.equal(await readFile(path.join(folder, "a.txt"), "utf8"), "title-a");
            } else {
                assert.match(status, /Completed both stages/);
                assert.equal(submissions.length - initialCount, 6);
                assert.deepEqual(previews, ["title-a\ntag-test", "title-b\ntag-test"]);
                for (const name of ["a", "b"]) assert.equal(await readFile(path.join(folder, `${name}.txt`), "utf8"), `title-${name}\ntag-test`);
            }
            console.log(shouldFail ? "Live failure test: stopped without writing or starting stage 2" : "Live success test: both appends finished before stage 2 read the updated files");
        } finally {
            clearTimeout(timer);
            controller.dispose();
            api.removeEventListener("executed", previewListener);
        }
    }
} finally {
    socket.close();
}
