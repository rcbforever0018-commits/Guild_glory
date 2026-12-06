BATTLE ROYALE — SQUAD CONTROL
COMPILED TERMUX DISTRIBUTION

DASHBOARD:
    cd encrypted
    bash run.sh

DASHBOARD ADDRESS:
    http://127.0.0.1:8088

TERMINAL MODE:
    python terminal.py

DEPENDENCIES:
    python -m pip install -r requirements.txt

PROJECT STRUCTURE:
    main<compiled extension>
    message_ids<compiled extension>
    CHINNUFF_pb2<compiled extension>
    StartMatch_pb2<compiled extension>
    infoClan_pb2<compiled extension>
    reqClan_pb2<compiled extension>

    ui_server.py
    web/
    accounts.json
    config.json
    devices.json

IMPORTANT:
    Compiled extensions require the same Python version
    and CPU architecture used during compilation.

    Keep account data private.

    Native compilation provides source obfuscation,
    not unbreakable encryption.

    Original project files remain unchanged.
