import os

import comfy.model_management
from comfy_api.latest import io

from .folder_batch_nodes import FB_FolderSyncQueue


class FB_TwoStageQueue(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="FolderBatch Two Stage Queue",
            display_name="FolderBatch Two Stage Queue",
            category="FolderBatch/Sync",
            description="Run two complete folder passes, releasing models before the first pass and between passes. Mute both stage output nodes; leave this controller enabled.",
            inputs=[
                io.String.Input("queue_node_id", default="", tooltip="ID of a FolderBatch Sync Queue with auto_queue off. Its folder settings must use widgets, not linked inputs."),
                io.String.Input("first_output_id", default="", tooltip="ID of the first pass output node, such as FolderBatch Append Text. Keep it muted in the saved workflow."),
                io.String.Input("second_output_id", default="", tooltip="ID of the second pass output node. Keep it muted in the saved workflow."),
            ],
            outputs=[],
            hidden=[io.Hidden.prompt, io.Hidden.unique_id, io.Hidden.extra_pnginfo],
            is_output_node=True,
        )

    @classmethod
    def fingerprint_inputs(cls, **kwargs):
        return float("nan")

    @classmethod
    def execute(cls, queue_node_id, first_output_id, second_output_id):
        ids = [str(value).strip() for value in (queue_node_id, first_output_id, second_output_id)]
        if any(not value or ":" in value for value in ids) or len(set(ids)) != 3:
            raise ValueError("Choose three different root-level node IDs: Sync Queue, first output, second output.")
        if str(cls.hidden.unique_id) in ids:
            raise ValueError("The controller cannot be used as a stage output.")
        queue = cls.hidden.prompt.get(ids[0])
        if not queue or queue["class_type"] != "FolderBatch Sync Queue":
            raise ValueError("queue_node_id must identify a FolderBatch Sync Queue.")
        inputs = queue["inputs"].copy()
        if any(isinstance(value, list) for value in inputs.values()):
            raise ValueError("The managed Sync Queue must use widget values, not linked inputs.")
        if inputs.get("auto_queue", True):
            raise ValueError("Turn off auto_queue on the managed Sync Queue.")
        inputs.update(start_at=0, auto_queue=False)
        result = FB_FolderSyncQueue().run(**inputs)
        count = result["ui"]["item_count"][0]
        if count == 0:
            raise ValueError("The managed Sync Queue has no matching items.")
        comfy.model_management.unload_all_models()
        comfy.model_management.soft_empty_cache()
        workflow = (cls.hidden.extra_pnginfo or {}).get("workflow", {})
        release = workflow.get("extra", {}).get("folderbatch_release_controller") == str(cls.hidden.unique_id)
        return io.NodeOutput(ui={"folderbatch_two_stage": [{
            "queue_node_id": ids[0],
            "first_output_id": ids[1],
            "second_output_id": ids[2],
            "item_count": count,
            "release": release,
        }]})


class FB_AppendText(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="FolderBatch Append Text",
            display_name="FolderBatch Append Text",
            category="FolderBatch/Text",
            description="Append a new line to an existing UTF-8 text file inside folder. Re-running appends again; it does not replace earlier text.",
            inputs=[
                io.String.Input("folder", default="", tooltip="Only existing .txt files within this folder may be changed."),
                io.String.Input("text_path", force_input=True),
                io.String.Input("text", force_input=True, multiline=True),
            ],
            outputs=[],
            is_output_node=True,
        )

    @classmethod
    def fingerprint_inputs(cls, **kwargs):
        return float("nan")

    @classmethod
    def execute(cls, folder, text_path, text):
        if not str(folder).strip():
            raise ValueError("Set the folder containing the text files.")
        root = os.path.realpath(folder)
        path = os.path.realpath(text_path)
        if os.path.commonpath([root, path]) != root or os.path.splitext(path)[1].lower() != ".txt":
            raise ValueError("text_path must be a .txt file inside folder.")
        with open(path, "r", encoding="utf-8-sig", newline="") as source:
            previous = source.read()
        if text:
            separator = "" if not previous or previous.endswith(("\n", "\r")) else "\n"
            with open(path, "a", encoding="utf-8", newline="") as target:
                target.write(separator + text)
        return io.NodeOutput()


NODE_CLASS_MAPPINGS = {
    "FolderBatch Two Stage Queue": FB_TwoStageQueue,
    "FolderBatch Append Text": FB_AppendText,
}
