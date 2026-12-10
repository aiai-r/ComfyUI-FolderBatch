import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { stagePrompt, TwoStageQueue } from "../web/modules/two_stage_queue.js";

const config = { queue_node_id: "1", first_output_id: "4", second_output_id: "7", item_count: 2 };
const output = {
    "1": { class_type: "FolderBatch Sync Queue", inputs: { auto_queue: false, start_at: 0 } },
    "2": { class_type: "FolderBatch Load Image", inputs: { image_path: ["1", 1] } },
    "3": { class_type: "WDTimmTagger", inputs: { image: ["2", 0] } },
    "4": { class_type: "FolderBatch Append Text", inputs: { text: ["3", 0], text_path: ["1", 3] } },
    "5": { class_type: "FolderBatch Load Text", inputs: { text_path: ["1", 3] } },
    "6": { class_type: "llama_cpp_instruct_adv", inputs: { images: ["2", 0], custom_prompt: ["5", 0] } },
    "7": { class_type: "Save Text File", inputs: { text: ["6", 0] } },
    "8": { class_type: "FolderBatch Two Stage Queue", inputs: {} },
};

function fixture({ failAt = -1, early = true, pause = false } = {}) {
    const api = new EventTarget();
    const nodes = [{ id: "1", mode: 0 }, { id: "4", mode: 2 }, { id: "7", mode: 2 }];
    const graph = { id: "workflow-a", getNodeById: id => nodes.find(node => String(node.id) === String(id)) };
    const node = { id: "8", type: "FolderBatch Two Stage Queue", graph, mode: 0 };
    const app = { rootGraph: graph, graph, async graphToPrompt() {
        assert.equal(nodes[1].mode, 0);
        assert.equal(nodes[2].mode, 0);
        return { output: structuredClone(output), workflow: { id: graph.id, nodes: structuredClone(nodes) } };
    } };
    const submitted = [];
    const emit = (name, detail) => api.dispatchEvent(new CustomEvent(name, { detail: { workflow_id: graph.id, ...detail } }));
    api.queuePrompt = async (number, prompt) => {
        const position = submitted.length;
        const promptId = `item-${position}`;
        submitted.push(prompt);
        const complete = () => {
            if (prompt.output["8"]) emit("executed", {
                node: "8", prompt_id: promptId, output: { folderbatch_two_stage: [{ ...config, release: true }] },
            });
            emit(position === failAt ? "execution_error" : "execution_success", { prompt_id: promptId, exception_message: "test failure" });
        };
        if (!pause) {
            if (early) complete();
            else setImmediate().then(complete);
        }
        return { prompt_id: promptId };
    };
    const queue = new TwoStageQueue(node, app, api);
    const statuses = [];
    queue.onStatus = status => statuses.push(status);
    const start = () => {
        emit("executed", { node: "8", prompt_id: "bootstrap", output: { folderbatch_two_stage: [config] } });
        emit("execution_success", { prompt_id: "bootstrap" });
    };
    return { queue, start, submitted, emit, nodes, statuses };
}

for (const early of [true, false]) {
    const test = fixture({ early });
    test.start();
    for (let i = 0; i < 20 && test.queue.running; i++) await setImmediate();
    assert.equal(test.submitted.length, 5, "two first-pass items, one release, two second-pass items");
    assert.deepEqual(test.submitted.map(item => item.output["1"].inputs.start_at), [0, 1, 0, 0, 1]);
    for (const item of test.submitted.slice(0, 2)) {
        assert.ok(item.output["3"]);
        assert.ok(!item.output["6"]);
    }
    for (const item of test.submitted.slice(3)) {
        assert.ok(item.output["6"]);
        assert.ok(!item.output["3"]);
    }
    assert.deepEqual(test.nodes.map(node => node.mode), [0, 2, 2]);
    assert.ok(test.submitted.every(item => item.workflow.nodes.filter(node => ["4", "7"].includes(node.id)).every(node => node.mode === 2)));
    assert.match(test.statuses.at(-1), /Completed both stages/);
    test.queue.dispose();
}

{
    const test = fixture({ failAt: 0 });
    test.start();
    await setImmediate();
    assert.equal(test.submitted.length, 1);
    assert.equal(test.queue.running, false);
    assert.match(test.statuses.at(-1), /test failure/);
    test.queue.dispose();
}

{
    const test = fixture({ pause: true });
    test.start();
    await setImmediate();
    test.queue.stop();
    test.emit("execution_success", { prompt_id: "item-0" });
    test.emit("executed", { node: "8", prompt_id: "old-release", output: { folderbatch_two_stage: [{ ...config, release: true }] } });
    test.emit("execution_success", { prompt_id: "old-release" });
    await setImmediate();
    assert.equal(test.submitted.length, 1);
    assert.equal(test.queue.running, false);
    test.queue.dispose();
}

{
    const test = fixture();
    test.emit("executed", { workflow_id: "other", node: "8", prompt_id: "other", output: { folderbatch_two_stage: [config] } });
    test.emit("execution_success", { prompt_id: "other" });
    await setImmediate();
    assert.equal(test.submitted.length, 0);
    test.queue.dispose();
}

assert.throws(() => stagePrompt({ a: { inputs: { source: ["b", 0] } }, b: { inputs: { source: ["a", 0] } } }, "a", "control"), /cycle/);
assert.throws(() => stagePrompt(output, "8", "8"), /controller/);
console.log("Two-stage queue tests passed");
