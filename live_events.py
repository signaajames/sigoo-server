"""Bounded, thread-safe log/event fan-out with SSE reconnect replay."""
import asyncio
from collections import deque
from datetime import datetime, timezone
import json
import logging
import threading


class EventHub:
    def __init__(self, capacity=2000):
        self.lock = threading.RLock()
        self.events = deque(maxlen=capacity)
        self.sequence = 0
        self.subscribers = set()
        self.closed = False

    def close(self):
        with self.lock:
            if not self.closed:
                self.publish('Server shutting down; live stream closing.', kind='shutdown')
                self.closed = True

    def publish(self, message='', *, source='server', level='INFO', kind='log', job_id=None, **data):
        with self.lock:
            if self.closed and kind != 'shutdown':
                return None
            self.sequence += 1
            reserved = ('id', 'timestamp', 'source', 'level', 'type', 'message', 'job_id')
            extra = {k: v for k, v in data.items() if k not in reserved}
            event = dict(id=self.sequence, timestamp=datetime.now(timezone.utc).isoformat(),
                         source=source, level=level, type=kind, message=str(message)[:2400],
                         job_id=job_id, **extra)
            self.events.append(event)
            for loop, queue in tuple(self.subscribers):
                def deliver(queue=queue, event=event):
                    if queue.full():
                        queue.get_nowait()
                    queue.put_nowait(event)
                try:
                    loop.call_soon_threadsafe(deliver)
                except RuntimeError:
                    self.subscribers.discard((loop, queue))
        return event

    def snapshot(self, after=0, limit=500):
        with self.lock:
            return [event.copy() for event in self.events if event['id'] > after][-limit:]

    async def stream(self, after=0, source=None, job_id=None):
        loop, queue = asyncio.get_running_loop(), asyncio.Queue(maxsize=256)
        subscriber = (loop, queue)
        with self.lock:
            if self.closed:
                return
            reset = after > self.sequence
            if reset:
                after = 0
            backlog = self.snapshot(after, 500)
            self.subscribers.add(subscriber)
        def matches(event):
            return (not source or event['source'] == source) and (not job_id or event['job_id'] == job_id)
        def encode(event):
            return f"id: {event['id']}\nevent: {event['type']}\ndata: {json.dumps(event, ensure_ascii=False)}\n\n"
        try:
            if reset:
                yield 'id: 0\nevent: reset\ndata: {"message":"Server restarted; event cursor reset."}\n\n'
            if after and backlog and backlog[0]['id'] > after + 1:
                yield 'event: gap\ndata: {"message":"Some older events expired; replaying retained logs."}\n\n'
            for event in backlog:
                if matches(event):
                    yield encode(event)
                if event['type'] == 'shutdown':
                    return
            while True:
                try:
                    event = await asyncio.wait_for(queue.get(), 15)
                    if matches(event):
                        yield encode(event)
                    if event['type'] == 'shutdown':
                        return
                except asyncio.TimeoutError:
                    yield ': heartbeat\n\n'
        finally:
            with self.lock:
                self.subscribers.discard(subscriber)


class HubLogHandler(logging.Handler):
    def __init__(self, hub):
        super().__init__()
        self.hub = hub

    def emit(self, record):
        if record.name == 'translation':
            source = 'translation'
        elif record.name in ('kokoro-server', 'model_worker'):
            source = 'kokoro'
        else:
            source = 'server'
        try:
            message = self.format(record)
            self.hub.publish(message, source=source, level=record.levelname)
        except Exception:
            self.handleError(record)
