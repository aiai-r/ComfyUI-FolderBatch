export function stagePrompt(output, targetId, controllerId) {
    const selected = {};
    const visiting = new Set();
    function visit(id) {
        if (id === controllerId) throw new Error("A stage must not depend on the controller.");
        if (visiting.has(id)) throw new Error("The stage contains a dependency cycle.");
        if (selected[id]) return;
        const node = output[id];
        if (!node) throw new Error(`Stage node ${id} is missing from the prompt.`);
        visiting.add(id);
        for (const value of Object.values(node.inputs)) {
            if (Array.isArray(value) && value.length === 2) visit(String(value[0]));
        }
        visiting.delete(id);
        selected[id] = structuredClone(node);
    }
    visit(String(targetId));
    return selected;
}

export class TwoStageQueue {
    constructor(node, app, api) {
        this.node = node;
        this.app = app;
        this.api = api;
        this.running = false;
        this.pending = null;
        this.bootstrap = null;
        this.submitting = null;
        this.listeners = {
            executed: event => this.executed(event.detail),
            execution_success: event => this.outcome(event.detail, true),
            execution_error: event => this.outcome(event.detail, false),
            execution_interrupted: event => this.outcome(event.detail, false),
            reconnecting: () => this.stop("Disconnected; completion is unconfirmed. Run again manually."),
        };
        for (const [name, listener] of Object.entries(this.listeners)) api.addEventListener(name, listener);
    }

    show(text) {
        this.onStatus?.(text);
        this.node.setDirtyCanvas?.(true, true);
    }

    stop(message = "Stopped; the current item may still finish.") {
        this.running = false;
        this.pending = null;
        this.bootstrap = null;
        this.show(message);
    }

    fail(error) {
        this.stop(`Stopped: ${error.message}`);
        console.error("[FolderBatch Two Stage Queue]", error);
    }

    dispose() {
        this.stop("Controller removed.");
        for (const [name, listener] of Object.entries(this.listeners)) this.api.removeEventListener(name, listener);
    }

    executed(detail) {
        if (this.running || this.node.mode === 2) return;
        const graph = this.app.rootGraph ?? this.app.graph;
        if (this.node.graph !== graph || detail.workflow_id !== graph?.id) return;
        if (String(detail.node) !== String(this.node.id)) return;
        const config = detail.output?.folderbatch_two_stage?.[0];
        if (config && !config.release) {
            this.bootstrap = { promptId: detail.prompt_id, config, graph };
            this.show("Preparing two-stage batch...");
        }
    }

    outcome(detail, success) {
        if (this.bootstrap?.promptId === detail.prompt_id) {
            const bootstrap = this.bootstrap;
            this.bootstrap = null;
            if (!success) return this.stop("Start failed.");
            this.start(bootstrap).catch(error => this.fail(error));
            return;
        }
        if (!this.running) return;
        if (this.pending?.promptId === detail.prompt_id) {
            const pending = this.pending;
            this.pending = null;
            this.finish(pending, success, detail).catch(error => this.fail(error));
        } else if (this.submitting) {
            this.submitting.set(detail.prompt_id, { success, detail });
        }
    }

    async start({ config, graph }) {
        if (this.running) return;
        this.running = true;
        this.config = config;
        this.graph = graph;
        const first = graph.getNodeById(config.first_output_id);
        const second = graph.getNodeById(config.second_output_id);
        if (!first || !second) throw new Error("Choose both stage output node IDs.");
        if (first.mode !== 2 || second.mode !== 2) throw new Error("Mute both stage output nodes before starting.");
        let snapshot;
        try {
            first.mode = 0;
            second.mode = 0;
            snapshot = await this.app.graphToPrompt(graph);
        } finally {
            first.mode = 2;
            second.mode = 2;
        }
        this.workflow = structuredClone(snapshot.workflow);
        for (const node of this.workflow.nodes) {
            if ([config.first_output_id, config.second_output_id].includes(String(node.id))) node.mode = 2;
        }
        this.templates = [
            stagePrompt(snapshot.output, config.first_output_id, String(this.node.id)),
            stagePrompt(snapshot.output, config.second_output_id, String(this.node.id)),
        ];
        for (const template of this.templates) {
            const queue = template[config.queue_node_id];
            if (queue?.class_type !== "FolderBatch Sync Queue") throw new Error("Both stages must depend on the managed Sync Queue.");
            if (queue.inputs.auto_queue !== false) throw new Error("Turn off auto_queue on the managed Sync Queue.");
        }
        if (!this.running) return;
        await this.submit("stage", 0, 0);
    }

    async submit(kind, phase, index) {
        if (!this.running) return;
        const output = kind === "release" ? {
            [String(this.node.id)]: {
                class_type: "FolderBatch Two Stage Queue",
                inputs: {
                    queue_node_id: this.config.queue_node_id,
                    first_output_id: this.config.first_output_id,
                    second_output_id: this.config.second_output_id,
                },
            },
            [this.config.queue_node_id]: structuredClone(this.templates[0][this.config.queue_node_id]),
        } : structuredClone(this.templates[phase]);
        output[this.config.queue_node_id].inputs.start_at = index;
        output[this.config.queue_node_id].inputs.auto_queue = false;
        const workflow = structuredClone(this.workflow);
        if (kind === "release") {
            workflow.extra ??= {};
            workflow.extra.folderbatch_release_controller = String(this.node.id);
        }
        const queue = workflow.nodes.find(node => String(node.id) === this.config.queue_node_id);
        if (queue?.widgets_values_named) queue.widgets_values_named.start_at = index;
        const position = queue?.inputs?.filter(input => input.widget).findIndex(input => input.name === "start_at");
        if (position >= 0 && Array.isArray(queue.widgets_values)) queue.widgets_values[position] = index;
        this.show(kind === "release" ? "Releasing models between stages..." : `Stage ${phase + 1}/2: ${index + 1}/${this.config.item_count}`);
        const early = new Map();
        this.submitting = early;
        let result;
        try {
            result = await this.api.queuePrompt(0, { output, workflow });
        } finally {
            this.submitting = null;
        }
        if (!this.running) return;
        if (!result.prompt_id) throw new Error("The server did not accept the batch item.");
        const pending = { promptId: result.prompt_id, kind, phase, index };
        this.pending = pending;
        const outcome = early.get(result.prompt_id);
        if (outcome) {
            this.pending = null;
            await this.finish(pending, outcome.success, outcome.detail);
        }
    }

    async finish(pending, success, detail) {
        if (!this.running) return;
        if (!success) {
            this.stop(`Stopped at stage ${pending.phase + 1}, item ${pending.index + 1}: ${detail.exception_message ?? "interrupted"}`);
            return;
        }
        if (pending.kind === "release") return this.submit("stage", 1, 0);
        if (pending.index + 1 < this.config.item_count) return this.submit("stage", pending.phase, pending.index + 1);
        if (pending.phase === 0) return this.submit("release", 0, 0);
        this.running = false;
        this.show(`Completed both stages: ${this.config.item_count} items each.`);
    }
}
