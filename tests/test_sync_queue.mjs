import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { setImmediate } from "node:timers/promises";

const source = readFileSync(new URL("../web/folderbatch_sync_queue.js", import.meta.url), "utf8")
    .replace(/^import .*;\r?\n/gm, "");

async function createQueue() {
    const api = new EventTarget();
    let extension;
    let queued = 0;
    const graph = { id: "workflow-a", getNodeById: id => String(id) === "1" ? node : null };
    const app = {
        rootGraph: graph,
        graph,
        registerExtension: value => { extension = value; },
        queuePrompt: () => { queued++; },
    };
    vm.runInNewContext(source, {
        app, api, URLSearchParams,
        findWidgetByName: (node, name) => node.widgets.find(widget => widget.name === name),
        sleep: async () => {},
        setTimeout: () => {},
    });
    class QueueNode {
        constructor() {
            this.id = "1";
            this.type = "FolderBatch Sync Queue";
            this.widgets = [
                { name: "start_at", value: 0 },
                { name: "auto_queue", value: true },
                { name: "item_count", value: 3 },
                { name: "progress", value: 0 },
            ];
        }
    }
    await extension.beforeRegisterNodeDef(QueueNode, { name: "FolderBatch Sync Queue" });
    const node = new QueueNode();
    node.graph = graph;
    node.onNodeCreated();
    await extension.setup?.();
    const message = { item_count: [3], start_at: [0] };
    const emit = (workflowId = graph.id, output = message) => api.dispatchEvent(new CustomEvent("executed", {
        detail: { node: "1", workflow_id: workflowId, prompt_id: "prompt-a", output },
    }));
    return { node, message, emit, queued: () => queued };
}

// FolderBatch runs before the prompt response, so the frontend skips onExecuted.
{
    const { node, emit, queued } = await createQueue();
    emit();
    await setImmediate();
    assert.equal(node.widgets[0].value, 1, "Advance even when the frontend drops onExecuted");
    assert.equal(queued(), 1);
}

// A normal frontend callback and the raw event must never queue twice.
for (const callbackFirst of [true, false]) {
    const { node, message, emit, queued } = await createQueue();
    if (callbackFirst) await node.onExecuted(message);
    emit();
    if (!callbackFirst) await node.onExecuted(message);
    await setImmediate();
    assert.equal(node.widgets[0].value, 1);
    assert.equal(queued(), 1);
}

{
    const { node, emit, queued } = await createQueue();
    emit("another-workflow");
    await setImmediate();
    assert.equal(node.widgets[0].value, 0);
    assert.equal(queued(), 0);
}

{
    const { node, emit, queued } = await createQueue();
    node.widgets[1].value = false;
    emit();
    await setImmediate();
    assert.equal(node.widgets[0].value, 1);
    assert.equal(queued(), 0);
}

{
    const { node, message, emit, queued } = await createQueue();
    message.start_at[0] = 2;
    emit();
    await setImmediate();
    assert.equal(node.widgets[0].value, 0);
    assert.equal(queued(), 0);
}

{
    const { node, emit, queued } = await createQueue();
    for (let index = 0; index < 3; index++) {
        const output = { item_count: [3], start_at: [index] };
        emit("workflow-a", output);
        await node.onExecuted(output);
        await setImmediate();
        assert.equal(node.widgets[0].value, index === 2 ? 0 : index + 1);
        assert.equal(queued(), Math.min(index + 1, 2));
    }
}

console.log("Sync Queue execution-event tests passed");
