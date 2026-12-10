import { app } from "/scripts/app.js";
import { api } from "/scripts/api.js";
import { findWidgetByName, sleep } from "./modules/utils.js";

const API_BASE_URL = "/folderbatch/sync-queue/";

class FolderBatchSyncQueue {
    node;
    startAtWidget;
    itemCountWidget;
    autoQueueWidget;
    progressWidget;
    itemCount = 0;
    lastOutput;

    getParams() {
        const names = [
            "common_folder",
            "sync_mode",
            "missing_policy",
            "sort_by",
            "order_by",
            "use_image",
            "image_folder",
            "image_extension",
            "use_video",
            "video_folder",
            "video_extension",
            "use_text",
            "text_folder",
            "text_extension",
            "text_unit_mode",
            "skip_empty_lines",
            "use_audio",
            "audio_folder",
            "audio_extension",
        ];

        const params = new URLSearchParams();
        for (const name of names) {
            const widget = findWidgetByName(this.node, name);
            const value = widget?.value ?? "";
            params.set(name, String(value));
        }
        return params.toString();
    }

    getItemCount() {
        return new Promise(async (resolve) => {
            const url = API_BASE_URL + `get_sync_count?${this.getParams()}`;
            const response = await fetch(url);
            const data = await response.json();
            this.itemCount = parseInt(data["item_count"]);
            resolve(this.itemCount);
        });
    }

    refreshItemCount() {
        if (this.itemCountWidget) {
            this.itemCountWidget.value = this.itemCount;
        }
    }

    refreshProgress(startAt) {
        if (this.progressWidget && this.itemCount > 0) {
            this.progressWidget.value = (startAt + 1) / this.itemCount;
        }
    }

    handleExecuted(message) {
        if (this.lastOutput === message) return;
        this.lastOutput = message;
        return this.onExecuted(message.item_count[0], message.start_at[0]);
    }

    async onExecuted(itemCount, startAt) {
        if (startAt + 1 < itemCount) {
            this.startAtWidget.value = startAt + 1;
            this.refreshProgress(startAt);

            if (this.autoQueueWidget.value) {
                await sleep(200);
                app.queuePrompt(0, 1);
            }
        } else if (startAt + 1 >= itemCount) {
            this.startAtWidget.value = 0;
            if (this.progressWidget) {
                this.progressWidget.value = 0;
            }
        }
    }

    initWidget(node, startAtWidget, itemCountWidget, autoQueueWidget, progressWidget) {
        this.node = node;
        this.startAtWidget = startAtWidget;
        this.itemCountWidget = itemCountWidget;
        this.autoQueueWidget = autoQueueWidget;
        this.progressWidget = progressWidget;

        const watchedNames = [
            "common_folder",
            "sync_mode",
            "missing_policy",
            "sort_by",
            "order_by",
            "use_image",
            "image_folder",
            "image_extension",
            "use_video",
            "video_folder",
            "video_extension",
            "use_text",
            "text_folder",
            "text_extension",
            "text_unit_mode",
            "skip_empty_lines",
            "use_audio",
            "audio_folder",
            "audio_extension",
        ];

        for (const name of watchedNames) {
            const widget = findWidgetByName(node, name);
            if (!widget) continue;
            widget.callback = async () => {
                await this.getItemCount();
                this.refreshItemCount();
            };
        }

        setTimeout(async () => {
            await this.getItemCount();
            this.refreshItemCount();
        }, 100);
    }
}

app.registerExtension({
    name: "Comfy.FolderBatch.FolderBatchSyncQueue",

    setup() {
        // Early outputs can arrive before the frontend registers prompt ownership.
        api.addEventListener("executed", ({ detail }) => {
            const graph = app.rootGraph ?? app.graph;
            if (!detail.workflow_id || detail.workflow_id !== graph?.id) return;
            const node = graph.getNodeById(detail.display_node ?? detail.node);
            if (node?.type !== "FolderBatch Sync Queue") return;
            node.folderBatchQueue.handleExecuted(detail.output);
        });
    },

    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "FolderBatch Sync Queue") return;

        const origOnNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const r = origOnNodeCreated ? origOnNodeCreated.apply(this) : undefined;
            const folderSyncQueue = new FolderBatchSyncQueue();

            const startAtWidget = findWidgetByName(this, "start_at");
            const autoQueueWidget = findWidgetByName(this, "auto_queue");
            const itemCountWidget = findWidgetByName(this, "item_count");
            const progressWidget = findWidgetByName(this, "progress");

            folderSyncQueue.initWidget(
                this,
                startAtWidget,
                itemCountWidget,
                autoQueueWidget,
                progressWidget
            );
            this.folderBatchQueue = folderSyncQueue;

            return r;
        };

        const onExecuted = nodeType.prototype.onExecuted;
        nodeType.prototype.onExecuted = async function (message) {
            onExecuted?.apply(this, arguments);

            this.folderBatchQueue.handleExecuted(message);
        };
    },
});
