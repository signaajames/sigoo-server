"""Keep PyTorch and its CUDA context in a disposable child process."""
import logging
import multiprocessing
import queue
import sys
import threading
import time

log = logging.getLogger(__name__)


class WorkerLogStream:
    encoding = 'utf-8'

    def __init__(self, messages):
        self.messages, self.buffer = messages, ''

    def write(self, text):
        self.buffer += text
        while '\n' in self.buffer or len(self.buffer) > 2400:
            if '\n' in self.buffer:
                line, self.buffer = self.buffer.split('\n', 1)
            else:
                line, self.buffer = self.buffer[:2400], self.buffer[2400:]
            if line:
                try:
                    self.messages.put_nowait(line[:2400])
                except queue.Full:
                    pass
        return len(text)

    def flush(self):
        if self.buffer:
            self.write('\n')

    def isatty(self):
        return False


def worker_main(connection, model_loader, log_queue=None):
    if log_queue is not None:
        log_queue.cancel_join_thread()
        sys.stdout = sys.stderr = WorkerLogStream(log_queue)
        logging.basicConfig(level=logging.INFO, force=True)
    import torch

    def metrics():
        return dict(allocated=torch.cuda.memory_allocated() if torch.cuda.is_available() else 0,
                    reserved=torch.cuda.memory_reserved() if torch.cuda.is_available() else 0)

    try:
        if model_loader is None:
            from server import load_model
            model_loader = load_model
        model = model_loader()
        connection.send(dict(ok=True, metrics=metrics()))
        while True:
            params = connection.recv()
            if params is None:
                break
            try:
                with torch.inference_mode():
                    output = model.generate(**params)
                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
                connection.send(dict(ok=True, output=output, metrics=metrics()))
            except Exception as exc:
                log.exception('Model worker generation failed')
                connection.send(dict(ok=False, error=f'{type(exc).__name__}: {exc}'[:500]))
                break  # A fresh process handles the next request after a failure.
    except (EOFError, BrokenPipeError):
        pass
    except Exception as exc:
        log.exception('Model worker failed to load')
        try:
            connection.send(dict(ok=False, error=f'Model worker failed to load: {type(exc).__name__}: {exc}'[:500]))
        except (BrokenPipeError, EOFError, OSError):
            pass
    finally:
        if log_queue is not None:
            sys.stderr.flush()
        connection.close()


class ProcessModel:
    def __init__(self, model_loader=None, log_callback=None, name='kokoro'):
        context = multiprocessing.get_context('spawn')
        self._log_queue = context.Queue(maxsize=500) if log_callback else None
        self._log_stop = threading.Event()
        self._log_thread = None
        if log_callback:
            messages = self._log_queue
            def drain():
                while True:
                    try:
                        log_callback(messages.get(timeout=.2))
                    except queue.Empty:
                        if self._log_stop.is_set():
                            return
            self._log_thread = threading.Thread(target=drain, name=f'{name}-worker-logs', daemon=True)
            self._log_thread.start()
        self.connection, child_connection = context.Pipe()
        self.process = context.Process(target=worker_main, args=(child_connection, model_loader, self._log_queue),
                                       name=f'{name}-model', daemon=True)
        self._metrics = dict(allocated=0, reserved=0)
        try:
            self.process.start()
            child_connection.close()
            self._receive(timeout=300)
        except BaseException:
            child_connection.close()
            self.close()
            raise

    def _receive(self, timeout):
        deadline = time.monotonic() + timeout
        while not self.connection.poll(.2):
            if not self.process.is_alive():
                raise RuntimeError('Model worker exited unexpectedly')
            if time.monotonic() >= deadline:
                raise TimeoutError('Model worker timed out')
        try:
            response = self.connection.recv()
        except EOFError:
            raise RuntimeError('Model worker disconnected') from None
        if not response['ok']:
            raise RuntimeError(response['error'])
        self._metrics = response['metrics']
        return response

    def generate(self, **params):
        # Returns whatever the child model's generate() returned (Kokoro: wave, sample_rate).
        self.connection.send(params)
        return self._receive(timeout=600)['output']

    def gpu_metrics(self):
        # Last report from the worker; health checks never create a CUDA context.
        return self._metrics.copy()

    def close(self):
        try:
            if self.process.pid is not None:
                if self.process.is_alive():
                    try:
                        self.connection.send(None)
                    except (BrokenPipeError, EOFError, OSError):
                        pass
                    self.process.join(timeout=2)
                if self.process.is_alive():
                    self.process.terminate()
                    self.process.join(timeout=2)
                if self.process.is_alive():
                    self.process.kill()
                    self.process.join()
        finally:
            self.connection.close()
            self._metrics = dict(allocated=0, reserved=0)
            if self._log_queue is not None:
                self._log_stop.set()
                self._log_thread.join(timeout=2)
                self._log_queue.close()
                self._log_queue = None
