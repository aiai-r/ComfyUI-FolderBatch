"""
@author: FolderBatch
@title: FolderBatch Nodes
@description: Folder-based batch queue helpers for ComfyUI
"""

from .nodes.folder_batch_nodes import NODE_CLASS_MAPPINGS, NODE_DISPLAY_NAME_MAPPINGS
from .nodes.two_stage import NODE_CLASS_MAPPINGS as TWO_STAGE_NODES

NODE_CLASS_MAPPINGS = {**NODE_CLASS_MAPPINGS, **TWO_STAGE_NODES}

WEB_DIRECTORY = "./web"

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
