import { app } from "/scripts/app.js";
import { api } from "/scripts/api.js";
import { TwoStageQueue } from "./modules/two_stage_queue.js";

app.registerExtension({
    name: "Comfy.FolderBatch.TwoStageQueue",

    beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "FolderBatch Two Stage Queue") return;
        const created = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = created?.apply(this, arguments);
            const queue = new TwoStageQueue(this, app, api);
            const status = this.addWidget("text", "status", "Ready", () => {}, { serialize: false });
            status.options.read_only = true;
            queue.onStatus = text => { status.value = text; };
            this.addWidget("button", "Stop after current item", null, () => queue.stop(), { serialize: false });
            const removed = this.onRemoved;
            this.onRemoved = function () {
                queue.dispose();
                return removed?.apply(this, arguments);
            };
            return result;
        };
    },
});
