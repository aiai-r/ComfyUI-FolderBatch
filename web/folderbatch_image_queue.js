import { app } from "/scripts/app.js";
import { api } from "/scripts/api.js";
import { findWidgetByName, sleep } from "./modules/utils.js";

const API_BASE_URL = "/folderbatch/image-queue/";

class FolderBatchImageQueue {
    folderWidget;
    extensionWidget;
    startAtWidget;
    imageCountWidget;
    autoQueueWidget;
    progressWidget;
    lastOutput;
    imageCount = 0;

    getImageCount() {
        return new Promise(async (resolve) => {
            const folder = encodeURIComponent(this.folderWidget.value ?? "");
            const extension = encodeURIComponent(this.extensionWidget.value ?? "");
            const url = API_BASE_URL + `get_image_count?folder=${folder}&extension=${extension}`;

            const response = await fetch(url);
            const data = await response.json();
            this.imageCount = parseInt(data["image_count"]);
            resolve(this.imageCount);
        });
    }

    refreshImageCount() {
        if (this.imageCountWidget) {
            this.imageCountWidget.value = this.imageCount;
        }
    }

    refreshProgress(startAt) {
        if (this.progressWidget && this.imageCount > 0) {
            this.progressWidget.value = (startAt + 1) / this.imageCount;
        }
    }

    handleExecuted(message) {
        if (this.lastOutput === message) return;
        this.lastOutput = message;
        return this.onExecuted(message["image_count"][0], message["start_at"][0]);
    }

    async onExecuted(imageCount, startAt) {
        if (startAt + 1 < imageCount) {
            this.startAtWidget.value = startAt + 1;
            this.refreshProgress(startAt);

            if (this.autoQueueWidget.value) {
                await sleep(200);
                app.queuePrompt(0, 1);
            }
        } else if (startAt + 1 >= imageCount) {
            this.startAtWidget.value = 0;
            if (this.progressWidget) {
                this.progressWidget.value = 0;
            }
        }
    }

    initWidget(folderWidget, extensionWidget, startAtWidget, imageCountWidget, autoQueueWidget, progressWidget) {
        this.folderWidget = folderWidget;
        this.extensionWidget = extensionWidget;
        this.startAtWidget = startAtWidget;
        this.imageCountWidget = imageCountWidget;
        this.autoQueueWidget = autoQueueWidget;
        this.progressWidget = progressWidget;

        folderWidget.callback = async () => {
            await this.getImageCount();
            this.refreshImageCount();
        };
        extensionWidget.callback = async () => {
            await this.getImageCount();
            this.refreshImageCount();
        };

        setTimeout(async () => {
            await this.getImageCount();
            this.refreshImageCount();
        }, 100);
    }
}

app.registerExtension({
    name: "Comfy.FolderBatch.FolderBatchImageQueue",

    setup() {
        // Early outputs can arrive before the frontend registers prompt ownership.
        api.addEventListener("executed", ({ detail }) => {
            const graph = app.rootGraph ?? app.graph;
            if (!detail.workflow_id || detail.workflow_id !== graph?.id) return;
            const node = graph.getNodeById(detail.display_node ?? detail.node);
            if (node?.type !== "FolderBatch Image Queue") return;
            node.folderBatchQueue.handleExecuted(detail.output);
        });
    },

    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "FolderBatch Image Queue") return;

        const origOnNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const r = origOnNodeCreated ? origOnNodeCreated.apply(this) : undefined;
            const folderImageQueue = new FolderBatchImageQueue();

            const folderWidget = findWidgetByName(this, "folder");
            const extensionWidget = findWidgetByName(this, "extension");
            const startAtWidget = findWidgetByName(this, "start_at");
            const autoQueueWidget = findWidgetByName(this, "auto_queue");
            const imageCountWidget = findWidgetByName(this, "image_count");
            const progressWidget = findWidgetByName(this, "progress");

            folderImageQueue.initWidget(
                folderWidget,
                extensionWidget,
                startAtWidget,
                imageCountWidget,
                autoQueueWidget,
                progressWidget
            );
            this.folderBatchQueue = folderImageQueue;

            return r;
        };

        const onExecuted = nodeType.prototype.onExecuted;
        nodeType.prototype.onExecuted = async function (message) {
            onExecuted?.apply(this, arguments);

            this.folderBatchQueue.handleExecuted(message);
        };
    },
});
