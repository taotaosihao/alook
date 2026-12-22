"""Read one UTF-8 log from stdin and print a filtered timeline with source line numbers."""

import argparse
import json
import re
import sys
from datetime import datetime


def timeline(lines, device=None, task=None, contains=None):
    rows, invalid = [], []
    for number, line in enumerate(lines, 1):
        if not line.strip():
            continue
        match = re.fullmatch(
            r"([0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2})\s+(\S+)\s+(\S+)\s+(.+)",
            line.strip(),
        )
        if not match:
            invalid.append(number)
            continue
        time, machine, job, message = match.groups()
        try:
            datetime.fromisoformat(time)
        except ValueError:
            invalid.append(number)
            continue
        if (device and device != machine) or (task and task != job):
            continue
        if contains and contains not in message:
            continue
        rows.append(dict(line=number, time=time, device=machine, task=job, message=message))
    rows.sort(key=lambda row: row["time"])
    return dict(count=len(rows), invalidLines=invalid, rows=rows)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device")
    parser.add_argument("--task")
    parser.add_argument("--contains", help="Literal substring of the event message")
    args = parser.parse_args()
    print(json.dumps(timeline(sys.stdin, args.device, args.task, args.contains), ensure_ascii=False))
