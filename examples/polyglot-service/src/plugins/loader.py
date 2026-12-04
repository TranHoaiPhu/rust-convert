import importlib


def load_user_plugin(module_name, inline_source):
    mod = importlib.import_module(module_name)
    if inline_source:
        exec(inline_source, mod.__dict__)
    return mod
