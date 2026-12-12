import { app } from "/scripts/app.js";
import { api } from "/scripts/api.js";
import { findWidgetByName, sleep } from "./modules/utils.js";

const API_BASE_URL = "/folderbatch/audio-queue/";

class FolderBatchAudioQueue {
    folderWidget;
    extensionWidget;
    startAtWidget;
    audioCountWidget;
    autoQueueWidget;
    progressWidget;
    lastOutput;
    audioCount = 0;

    getAudioCount() {
        return new Promise(async (resolve) => {
            const folder = encodeURIComponent(this.folderWidget.value ?? "");
            const extension = encodeURIComponent(this.extensionWidget.value ?? "");
            const url = API_BASE_URL + `get_audio_count?folder=${folder}&extension=${extension}`;

            const response = await fetch(url);
            const data = await response.json();
            this.audioCount = parseInt(data["audio_count"]);
            resolve(this.audioCount);
        });
    }

    refreshAudioCount() {
        if (this.audioCountWidget) {
            this.audioCountWidget.value = this.audioCount;
        }
    }

    refreshProgress(startAt) {
        if (this.progressWidget && this.audioCount > 0) {
            this.progressWidget.value = (startAt + 1) / this.audioCount;
        }
    }

    handleExecuted(message) {
        if (this.lastOutput === message) return;
        this.lastOutput = message;
        return this.onExecuted(message["audio_count"][0], message["start_at"][0]);
    }

    async onExecuted(audioCount, startAt) {
        if (startAt + 1 < audioCount) {
            this.startAtWidget.value = startAt + 1;
            this.refreshProgress(startAt);

            if (this.autoQueueWidget.value) {
                await sleep(200);
                app.queuePrompt(0, 1);
            }
        } else if (startAt + 1 >= audioCount) {
            this.startAtWidget.value = 0;
            if (this.progressWidget) {
                this.progressWidget.value = 0;
            }
        }
    }

    initWidget(folderWidget, extensionWidget, startAtWidget, audioCountWidget, autoQueueWidget, progressWidget) {
        this.folderWidget = folderWidget;
        this.extensionWidget = extensionWidget;
        this.startAtWidget = startAtWidget;
        this.audioCountWidget = audioCountWidget;
        this.autoQueueWidget = autoQueueWidget;
        this.progressWidget = progressWidget;

        folderWidget.callback = async () => {
            await this.getAudioCount();
            this.refreshAudioCount();
        };
        extensionWidget.callback = async () => {
            await this.getAudioCount();
            this.refreshAudioCount();
        };

        setTimeout(async () => {
            await this.getAudioCount();
            this.refreshAudioCount();
        }, 100);
    }
}

app.registerExtension({
    name: "Comfy.FolderBatch.FolderBatchAudioQueue",

    setup() {
        // Early outputs can arrive before the frontend registers prompt ownership.
        api.addEventListener("executed", ({ detail }) => {
            const graph = app.rootGraph ?? app.graph;
            if (!detail.workflow_id || detail.workflow_id !== graph?.id) return;
            const node = graph.getNodeById(detail.display_node ?? detail.node);
            if (node?.type !== "FolderBatch Audio Queue") return;
            node.folderBatchQueue.handleExecuted(detail.output);
        });
    },

    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "FolderBatch Audio Queue") return;

        const origOnNodeCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const r = origOnNodeCreated ? origOnNodeCreated.apply(this) : undefined;
            const folderAudioQueue = new FolderBatchAudioQueue();

            const folderWidget = findWidgetByName(this, "folder");
            const extensionWidget = findWidgetByName(this, "extension");
            const startAtWidget = findWidgetByName(this, "start_at");
            const autoQueueWidget = findWidgetByName(this, "auto_queue");
            const audioCountWidget = findWidgetByName(this, "audio_count");
            const progressWidget = findWidgetByName(this, "progress");

            folderAudioQueue.initWidget(
                folderWidget,
                extensionWidget,
                startAtWidget,
                audioCountWidget,
                autoQueueWidget,
                progressWidget
            );
            this.folderBatchQueue = folderAudioQueue;

            return r;
        };

        const onExecuted = nodeType.prototype.onExecuted;
        nodeType.prototype.onExecuted = async function (message) {
            onExecuted?.apply(this, arguments);

            this.folderBatchQueue.handleExecuted(message);
        };
    },
});
