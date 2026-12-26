from functools import cached_property


class OrderModel:
    @property
    def total(self):
        return self._total

    @total.setter
    def total(self, amount):
        self._total = amount


class NotFound(ValueError):
    pass


class OrderListModel:
    @cached_property
    def status(self):
        return "active"
